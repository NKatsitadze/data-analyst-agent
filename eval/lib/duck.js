// DuckDB for Node scripts (data prep, gold answers, eval). Uses the same duckdb-wasm package as the website,
// so SQL behaves exactly as in the browser. This is the blocking build: queries run synchronously in-process.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const duckdb = require("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs");
const DIST = path.dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs"));

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Arrow gives BigInt for 64-bit integers; turn them into plain numbers (or strings when too large to be exact).
export function plain(v) {
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  return v;
}

export async function openDuck() {
  const bundles = {
    mvp: { mainModule: path.join(DIST, "duckdb-mvp.wasm"), mainWorker: "" },
    eh: { mainModule: path.join(DIST, "duckdb-eh.wasm"), mainWorker: "" },
  };
  const db = await duckdb.createDuckDB(bundles, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate(() => {});
  const conn = db.connect();
  return {
    db,
    // Rows as arrays of plain values, plus column names.
    query(sql) {
      const t = conn.query(sql);
      return {
        columns: t.schema.fields.map((f) => f.name),
        rows: t.toArray().map((r) => Object.values(r.toJSON()).map(plain)),
      };
    },
    registerFile(name, buffer) { db.registerFileBuffer(name, new Uint8Array(buffer)); },
    close() { conn.close(); db.reset(); },
  };
}
