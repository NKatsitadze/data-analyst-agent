// The eval datasets and how to load them, the same way the website loads uploaded files.
import fs from "node:fs";
import path from "node:path";
import { ROOT, openDuck } from "./duck.js";
import { loadSql, sandboxSql, tableName } from "../../web/agent/sql.js";

export const DATASETS = {
  owid: ["owid_co2.csv"],
  taxi: ["taxi_trips.parquet", "taxi_zones.csv"],
  shop: ["shop_orders.csv", "shop_customers.csv", "shop_products.csv"],
};

// Opens a fresh in-process DuckDB with one dataset loaded and the sandbox on. Returns the async db interface
// used by web/agent (query(sql) -> {columns, rows}) plus the loaded table names.
export async function openDataset(name) {
  const files = DATASETS[name];
  if (!files) throw new Error(`unknown dataset ${name}`);
  const duck = await openDuck();
  const tables = [];
  for (const f of files) {
    duck.registerFile(f, fs.readFileSync(path.join(ROOT, "web/samples", f)));
    const t = tableName(f, tables);
    duck.query(loadSql(f, t));
    tables.push(t);
  }
  for (const s of sandboxSql(files)) duck.query(s);
  return { tables, db: { query: async (sql) => duck.query(sql) }, close: () => duck.close() };
}
