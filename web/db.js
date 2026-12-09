// DuckDB in the browser (duckdb-wasm, the same package and version the eval uses in Node). The visitor's files
// are read into this in-page database and never uploaded anywhere.
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev57.0/+esm";
import { loadSql, SANDBOX_SQL, tableName } from "./agent/sql.js";

export const QUERY_TIMEOUT_MS = 20_000;

const plain = (v) => (typeof v === "bigint" ? (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()) : v);

async function startDuckDB() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const worker = new Worker(workerUrl);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);
  return db;
}

// Loads files ([{name, bytes: Uint8Array}]) into a fresh database, one table each, then turns the sandbox on
// (no file or network access, settings locked). Adding a file later means building a new database, since the
// sandbox can't be switched off. Returns {tables: [{name, file, rows}], db: {query}, close}.
export async function openFiles(files, onProgress = () => {}) {
  let instance, conn;
  const tables = [];

  async function build() {
    instance = await startDuckDB();
    conn = await instance.connect();
    tables.length = 0;
    for (const f of files) {
      onProgress(`Loading ${f.name}…`);
      // A copy: registering transfers the buffer to the worker, and a restart after a timeout needs the bytes again.
      await instance.registerFileBuffer(f.name, f.bytes.slice());
      const t = tableName(f.name, tables.map((x) => x.name));
      await conn.query(loadSql(f.name, t));
      const n = (await conn.query(`SELECT count(*) AS n FROM "${t}"`)).getChildAt(0).get(0);
      tables.push({ name: t, file: f.name, rows: Number(n) });
      await instance.dropFile(f.name); // the table holds the data now; free the file's copy
    }
    for (const s of SANDBOX_SQL) await conn.query(s);
  }
  await build();

  // A query that runs too long is stopped by throwing the whole database away and loading the files again;
  // the agent gets an error it can act on. One query at a time, in order.
  let chain = Promise.resolve();
  const once = async (sql) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Query stopped: it took longer than ${QUERY_TIMEOUT_MS / 1000} s. Try a simpler or more selective query.`)), QUERY_TIMEOUT_MS);
    });
    try {
      const t = await Promise.race([conn.query(sql), timeout]);
      const cols = t.schema.fields.map((f) => f.name);
      const vectors = cols.map((_, i) => t.getChildAt(i));
      const rows = [];
      for (let r = 0; r < t.numRows; r++) rows.push(vectors.map((v) => plain(v.get(r))));
      return { columns: cols, rows };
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
