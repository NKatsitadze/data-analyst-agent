// Generates the synthetic "shop" dataset: three CSV files with deliberate, realistic mess, from a fixed seed.
//   shop_products.csv   60 products; the category text has inconsistent casing and stray spaces
//   shop_customers.csv  800 customers; some city names have trailing spaces; some customers never order
//   shop_orders.csv     ~6,000 order rows, Jan 2024 - Jun 2025:
//     - order_date is text in two formats: YYYY-MM-DD and DD/MM/YYYY
//     - status is completed / cancelled / refunded (only completed orders are sales)
//     - ~2% of amounts are missing; ~1% of rows are exact duplicates (same order_id)
//     - planted patterns: a December peak, a September 2024 slump, Garden growing in 2025
// Everything is invented; names are combinations from short lists, not real people.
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
const rand = mulberry32(20261209);
const pick = (a) => a[Math.floor(rand() * a.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pad = (n) => String(n).padStart(2, "0");
const csv = (rows) => rows.map((r) => r.map((v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}).join(",")).join("\n") + "\n";

// Products
const CATS = { Electronics: [40, 900], Home: [8, 250], Toys: [5, 80], Books: [6, 45], Garden: [10, 300], Sports: [12, 400] };
const NOUNS = {
  Electronics: ["Headphones", "Speaker", "Charger", "Keyboard", "Mouse", "Monitor", "Tablet", "Router", "Webcam", "Smartwatch"],
  Home: ["Lamp", "Kettle", "Blanket", "Vase", "Mirror", "Clock", "Rug", "Towel Set", "Pan", "Chair"],
  Toys: ["Puzzle", "Robot Kit", "Doll", "Board Game", "Kite", "Blocks", "Yo-yo", "Train Set", "Ball", "Plush Bear"],
  Books: ["Cookbook", "Atlas", "Novel", "Poetry", "Biography", "Guidebook", "Comic", "Dictionary", "Workbook", "Journal"],
  Garden: ["Hose", "Shovel", "Planter", "Seeds Pack", "Gloves", "Sprinkler", "Rake", "Bird Feeder", "Pruner", "Wheelbarrow"],
  Sports: ["Yoga Mat", "Dumbbells", "Racket", "Bike Helmet", "Running Shoes", "Jump Rope", "Water Bottle", "Tent", "Backpack", "Skates"],
};
const ADJ = ["Classic", "Pro", "Mini", "Deluxe", "Eco", "Smart", "Ultra", "Basic", "Max", "Lite"];
const casing = (c) => { const r = rand(); return r < 0.7 ? c : r < 0.8 ? c.toLowerCase() : r < 0.9 ? c.toUpperCase() : ` ${c} `; };
const products = [];
let pid = 1;
for (const [cat, [lo, hi]] of Object.entries(CATS)) {
  const nouns = [...NOUNS[cat]];
  for (let i = 0; i < 10; i++) {
    const name = `${ADJ[(i + pid) % ADJ.length]} ${nouns.splice(Math.floor(rand() * nouns.length), 1)[0]}`;
    const price = Math.round((lo + rand() * (hi - lo)) * 100) / 100;
    products.push({ id: `P${String(pid++).padStart(3, "0")}`, name, cat, catText: casing(cat), price });
  }
}

// Customers
const FIRST = ["Nino", "Giorgi", "Ana", "Luka", "Mariam", "David", "Tamar", "Levan", "Elene", "Saba", "Keti", "Irakli", "Salome", "Nika", "Mari", "Dato", "Eka", "Lasha", "Sopo", "Gio"];
const LAST = ["Beridze", "Kapanadze", "Gelashvili", "Maisuradze", "Lomidze", "Tsiklauri", "Bolkvadze", "Nozadze", "Abuladze", "Mamedov", "Kvaratskhelia", "Chikovani", "Jgharkava", "Lobjanidze", "Dvali"];
const CITIES = [["Tbilisi", 0.45], ["Batumi", 0.15], ["Kutaisi", 0.12], ["Rustavi", 0.1], ["Gori", 0.06], ["Zugdidi", 0.06], ["Telavi", 0.06]];
const city = () => { let r = rand(); for (const [c, w] of CITIES) { if ((r -= w) < 0) return c; } return "Tbilisi"; };
const customers = [];
for (let i = 1; i <= 800; i++) {
  const c = city();
  const signup = new Date(Date.UTC(2023, 0, 1) + int(0, 880) * 86400000);
  customers.push({ id: 1000 + i, name: `${pick(FIRST)} ${pick(LAST)}`, city: c, cityText: rand() < 0.08 ? c + "  " : c, signup });
}

// Orders: monthly volume with planted patterns
const months = [];
for (let y = 2024, m = 1; y < 2025 || m <= 6; m === 12 ? (y++, m = 1) : m++) months.push([y, m]);
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const dmy = (d) => `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
const rows = [];
let oid = 50001;
for (const [y, m] of months) {
  let n = 300 + int(-25, 25);
  if (m === 12) n = Math.round(n * 1.6);
  if (y === 2024 && m === 9) n = Math.round(n * 0.65);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let i = 0; i < n; i++) {
    const date = new Date(Date.UTC(y, m - 1, int(1, days)));
    const eligible = customers.filter((c) => c.signup <= date);
    const cust = eligible[Math.floor(rand() * eligible.length)];
    let prod = pick(products);
    if (y === 2025 && rand() < 0.15) prod = pick(products.filter((p) => p.cat === "Garden"));
    const qty = rand() < 0.75 ? 1 : int(2, 4);
    const unit = Math.round(prod.price * (rand() < 0.2 ? 0.85 : 1) * 100) / 100; // 20% of orders at a 15% discount
    const r = rand();
    const status = r < 0.88 ? "completed" : r < 0.95 ? "cancelled" : "refunded";
    const amount = rand() < 0.02 ? null : Math.round(qty * unit * 100) / 100;
    rows.push({ order_id: oid++, customer_id: cust.id, product_id: prod.id, quantity: qty, unit_price: unit,
      date, dateText: rand() < 0.22 ? dmy(date) : iso(date), status, amount });
  }
}
rows.sort((a, b) => a.date - b.date || a.order_id - b.order_id);
const out = [];
for (const r of rows) {
  out.push(r);
  if (rand() < 0.01) out.push(r); // exact duplicate export row
}

const dir = path.join(ROOT, "web/samples");
fs.writeFileSync(path.join(dir, "shop_products.csv"), csv([["product_id", "product_name", "category", "list_price"],
  ...products.map((p) => [p.id, p.name, p.catText, p.price.toFixed(2)])]));
fs.writeFileSync(path.join(dir, "shop_customers.csv"), csv([["customer_id", "customer_name", "city", "signup_date"],
  ...customers.map((c) => [c.id, c.name, c.cityText, iso(c.signup)])]));
fs.writeFileSync(path.join(dir, "shop_orders.csv"), csv([["order_id", "customer_id", "product_id", "quantity", "unit_price", "order_date", "status", "amount"],
  ...out.map((r) => [r.order_id, r.customer_id, r.product_id, r.quantity, r.unit_price.toFixed(2), r.dateText, r.status, r.amount === null ? "" : r.amount.toFixed(2)])]));
console.log("products", products.length, "customers", customers.length, "order rows", out.length, "unique orders", rows.length);
