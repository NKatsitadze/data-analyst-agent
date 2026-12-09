// DuckDB in the browser (duckdb-wasm, the same package and version the eval uses in Node). The visitor's files
// are read into this in-page database and never uploaded anywhere.
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev57.0/+esm";
import { SETUP_SQL, isJson, isParquet, loadFile, sandboxSql, tableName } from "./agent/sql.js";

export const QUERY_TIMEOUT_MS = 20_000;

const plain = (v) => (typeof v === "bigint" ? (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()) : v);

// An Arrow result as {columns, rows} with plain values.
function rowsOf(t) {
  const columns = t.schema.fields.map((f) => f.name);
  const vectors = columns.map((_, i) => t.getChildAt(i));
  const rows = [];
  for (let r = 0; r < t.numRows; r++) rows.push(vectors.map((v) => plain(v.get(r))));
  return { columns, rows };
}

async function startDuckDB() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const worker = new Worker(workerUrl);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);
  return db;
}

// Loads files ([{name, blob}], where blob is a File or Blob) into a fresh database, one table each, then turns the
// sandbox on (no file or network access, settings locked). Parquet files are read lazily, straight from the
// visitor's disk through a file handle, so they don't have to fit in memory. Text and JSON are copied in once
// (see loadFile in agent/sql.js). Adding a file later means building a new database, since the sandbox can't be
// switched off. Returns {tables: [{name, file, rows, columns}], db: {query}, close}.
export async function openFiles(files, onProgress = () => {}) {
  let instance, conn;
  const tables = [];

  async function build() {
    instance = await startDuckDB();
    conn = await instance.connect();
    const q = async (sql) => rowsOf(await conn.query(sql));
    for (const s of SETUP_SQL) await conn.query(s);
    tables.length = 0;
    for (const f of files) {
      onProgress(`Loading ${f.name}…`);
      if (isParquet(f.name)) await instance.registerFileHandle(f.name, f.blob, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
      else await instance.registerFileBuffer(f.name, new Uint8Array(await f.blob.arrayBuffer()));
      const t = tableName(f.name, tables.map((x) => x.name));
      await loadFile({ query: q }, f.name, t, isJson(f.name) ? await f.blob.slice(0, 64).text() : "");
      const n = (await q(`SELECT count(*) FROM "${t}"`)).rows[0][0];
      const columns = (await q(`SELECT column_name, column_type FROM (DESCRIBE "${t}")`)).rows.map(([name, type]) => ({ name: String(name), type: String(type) }));
      tables.push({ name: t, file: f.name, rows: Number(n), columns }); // columns feed the sidebar's schema list
      if (!isParquet(f.name)) await instance.dropFile(f.name); // the table holds the file's data now
    }
    for (const s of sandboxSql(files.map((f) => f.name))) await conn.query(s);
  }
  try {
    await build();
  } catch (e) {
    await instance?.terminate().catch(() => {}); // a file that fails to load must not leave a worker behind
    throw e;
  }

  // A query that runs too long is stopped by throwing the whole database away and loading the files again;
  // the agent gets an error it can act on. One query at a time, in order.
  let chain = Promise.resolve();
  const once = async (sql) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Query stopped: it took longer than ${QUERY_TIMEOUT_MS / 1000} s. Try a simpler or more selective query.`)), QUERY_TIMEOUT_MS);
    });
    try {
      return rowsOf(await Promise.race([conn.query(sql), timeout]));
    } catch (e) {
      if (/Query stopped/.test(e.message)) {
        onProgress("Restarting the database after a slow query…");
        await instance.terminate().catch(() => {});
        await build();
        onProgress("");
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    tables,
    db: { query: (sql) => (chain = chain.then(() => once(sql), () => once(sql))) },
    close: () => instance.terminate(),
  };
}
