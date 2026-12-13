// The eval datasets and how to load them, the same way the website loads uploaded files.
import fs from "node:fs";
import path from "node:path";
import { ROOT, openDuck } from "./duck.js";
import { SETUP_SQL, loadFile, sandboxSql, tableName } from "../../web/agent/sql.js";

export const DATASETS = {
  owid: ["owid_co2.csv"],
  taxi: ["taxi_trips.parquet", "taxi_zones.csv"],
  shop: ["shop_orders.csv", "shop_customers.csv", "shop_products.csv"],
  support: ["support_tickets.json", "support_agents.jsonl"],
  // Eval only (not a site sample), in eval/data: meaning hidden in codes, a lookup table and history rows.
  billing: ["billing_accounts.csv", "billing_subscriptions.csv", "billing_events.csv", "billing_event_codes.csv", "billing_fx_rates.csv"],
  // Eval only, for hidden_dev tuning: different hidden-meaning traps from billing (the test set).
  warehouse: ["wh_orders.csv", "wh_status_codes.csv", "wh_shipments.csv", "wh_stock_log.csv", "wh_adjustments.csv", "wh_adjustment_codes.csv"],
};

// Site samples live in web/samples; eval-only datasets in eval/data.
const fileOf = (f) => [path.join(ROOT, "web/samples", f), path.join(ROOT, "eval/data", f)].find((p) => fs.existsSync(p));

// Opens a fresh in-process DuckDB with one dataset loaded and the sandbox on. Returns the async db interface
// used by web/agent (query(sql) -> {columns, rows}) plus the loaded table names.
export async function openDataset(name) {
  const files = DATASETS[name];
  if (!files) throw new Error(`unknown dataset ${name}`);
  return openFiles(files.map((f) => ({ name: f, bytes: fs.readFileSync(fileOf(f) ?? path.join(ROOT, "web/samples", f)) })));
}

// The same for any files: [{name, bytes}], where bytes is a Buffer or Uint8Array.
export async function openFiles(files) {
  const duck = await openDuck();
  const db = { query: async (sql) => duck.query(sql) };
  try {
    for (const s of SETUP_SQL) duck.query(s);
    const tables = [];
    for (const f of files) {
      duck.registerFile(f.name, f.bytes);
      const t = tableName(f.name, tables);
      await loadFile(db, f.name, t, Buffer.from(f.bytes.subarray(0, 64)).toString("utf8"));
      tables.push(t);
    }
    for (const s of sandboxSql(files.map((f) => f.name))) duck.query(s);
    return { tables, db, close: () => duck.close() };
  } catch (e) {
    duck.close();
    throw e;
  }
}
