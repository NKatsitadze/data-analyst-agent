// Generates the synthetic "warehouse" dataset (eval only, not a site sample, used for hidden_dev tuning questions),
// from a fixed seed. Like billing, its values are clean but what a row means is hidden, with different traps from
// the billing (test) set, so a prompt tuned on it has to generalize:
//   wh_orders.csv        one row per *version* of an order: every status change or edit adds a row, and only an
//                        order's latest version is current. Status is a one-letter code.
//   wh_status_codes.csv  what each status code means (X = cancelled).
//   wh_shipments.csv     one row per shipped order. weight is in weight_unit (kg or lb, by carrier);
//                        delivery_days is -1 while the parcel hasn't been delivered.
//   wh_stock_log.csv     stock on hand per SKU, logged only when it changes: the stock at a date is the SKU's
//                        latest row on or before it.
//   wh_adjustments.csv   stock write-offs and corrections, qty always positive; wh_adjustment_codes.csv says what each
//                        code means. A REV row reverses an earlier adjustment, which stays in the data.
// Period: orders January-June 2025, exported 1 July 2025. Everything is invented.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../eval/lib/duck.js";

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261212);
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (a) => a[Math.floor(rand() * a.length)];

const DAY = 24 * 3600 * 1000, HOUR = 3600 * 1000;
const START = Date.UTC(2025, 0, 1), END = Date.UTC(2025, 6, 1);
const ts = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

// Orders and their versions
const orders = [], shipments = [];
const CARRIERS = [["FastPost", "kg"], ["EuroShip", "kg"], ["AtlasFreight", "lb"]];
for (let i = 0; i < 900; i++) {
  const id = 70001 + i;
  let t = START + rand() * (END - START);
  let total = Math.round((20 + rand() * rand() * 600) * 100) / 100;
  let v = 0;
  const add = (status) => { if (t < END) orders.push({ order_id: id, version: ++v, status, order_total: total, updated_at: ts(t) }); };
  add("P");
  if (rand() < 0.15) { t += rand() * 20 * HOUR; total = Math.round(total * (0.6 + rand() * 0.8) * 100) / 100; add("P"); } // edited
  if (rand() < 0.05) { t += rand() * 30 * HOUR; add("X"); continue; } // cancelled before packing
  t += (4 + rand() * 40) * HOUR; add("K");
  if (rand() < 0.02) { t += rand() * 20 * HOUR; add("X"); continue; } // cancelled after packing
  t += (2 + rand() * 40) * HOUR; add("S");
  if (t >= END) continue;
  const shipped = t;
  const [carrier, unit] = pick(CARRIERS);
  const kg = 0.3 + rand() * rand() * 25;
  t += (1 + rand() * rand() * 9) * DAY; add("D");
  shipments.push({ shipment_id: `SH-${id}`, order_id: id, shipped_on: ymd(shipped), carrier,
    weight: Math.round((unit === "kg" ? kg : kg * 2.20462) * 100) / 100, weight_unit: unit,
    delivery_days: t < END ? Math.round((t - shipped) / DAY) : -1 });
}
orders.sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.order_id - b.order_id || a.version - b.version);
shipments.sort((a, b) => a.shipped_on.localeCompare(b.shipped_on) || a.order_id - b.order_id);

// Stock log: a row only when stock on hand changes
const stock = [];
for (let s = 1; s <= 60; s++) {
  const sku = `SKU-${String(s).padStart(3, "0")}`;
  let qty = int(20, 400), d = Date.UTC(2024, 11, 31);
  stock.push({ sku, logged_on: ymd(d), qty_on_hand: qty });
  const busy = rand() < 0.7;
  for (;;) {
    d += int(busy ? 5 : 20, busy ? 25 : 70) * DAY;
    if (d >= END) break;
    qty = Math.max(0, qty + int(-80, 120));
    stock.push({ sku, logged_on: ymd(d), qty_on_hand: qty });
  }
}
stock.sort((a, b) => a.logged_on.localeCompare(b.logged_on) || a.sku.localeCompare(b.sku));

// Stock adjustments (added after the first tuning runs; generated after everything above, so the other tables are
// unchanged). qty is always positive; the code says what it means. A REV row reverses the adjustment it points to
// (ref_adj_id), which stays in the data. One planted typo: 400 units of SKU-041 written off in April, reversed.
const adjustments = [];
let an = 1;
const adj = (sku, t, code, qty, ref = null) => { const a = { adj_id: `A${String(an++).padStart(4, "0")}`, sku, adj_date: ymd(t), code, qty, ref_adj_id: ref }; adjustments.push(a); return a; };
for (let i = 0; i < 260; i++) {
  const t = START + rand() * (END - START - 12 * DAY);
  const r = rand();
  const code = r < 0.45 ? "DMG" : r < 0.65 ? "LOSS" : r < 0.85 ? "FOUND" : "COUNT";
  const a = adj(`SKU-${String(int(1, 60)).padStart(3, "0")}`, t, code, int(1, 30));
  if ((code === "DMG" || code === "LOSS") && rand() < 0.12) adj(a.sku, t + int(1, 10) * DAY, "REV", a.qty, a.adj_id);
}
{ const t = Date.UTC(2025, 3, 14); const a = adj("SKU-041", t, "DMG", 400); adj("SKU-041", t + DAY, "REV", 400, a.adj_id); }
adjustments.sort((a, b) => a.adj_date.localeCompare(b.adj_date) || a.adj_id.localeCompare(b.adj_id));

const cell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows, cols) => [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n") + "\n";
const dir = path.join(ROOT, "eval/data");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "wh_orders.csv"), csv(orders, ["order_id", "version", "status", "order_total", "updated_at"]));
fs.writeFileSync(path.join(dir, "wh_status_codes.csv"), csv([
  { code: "P", meaning: "Placed, not packed yet" }, { code: "K", meaning: "Packed, waiting for the courier" },
  { code: "S", meaning: "Shipped" }, { code: "D", meaning: "Delivered" }, { code: "X", meaning: "Cancelled" },
], ["code", "meaning"]));
fs.writeFileSync(path.join(dir, "wh_shipments.csv"), csv(shipments, ["shipment_id", "order_id", "shipped_on", "carrier", "weight", "weight_unit", "delivery_days"]));
fs.writeFileSync(path.join(dir, "wh_stock_log.csv"), csv(stock, ["sku", "logged_on", "qty_on_hand"]));
fs.writeFileSync(path.join(dir, "wh_adjustments.csv"), csv(adjustments, ["adj_id", "sku", "adj_date", "code", "qty", "ref_adj_id"]));
fs.writeFileSync(path.join(dir, "wh_adjustment_codes.csv"), csv([
  { code: "DMG", meaning: "Damaged stock written off" }, { code: "LOSS", meaning: "Stock lost or stolen, written off" },
  { code: "FOUND", meaning: "Stock found that was missing (adds stock)" }, { code: "COUNT", meaning: "Correction after a stock count (adds stock)" },
  { code: "REV", meaning: "Reverses the referenced adjustment, which was entered by mistake; that row is kept" },
], ["code", "meaning"]));
console.log("order versions", orders.length, "shipments", shipments.length, "stock rows", stock.length);
