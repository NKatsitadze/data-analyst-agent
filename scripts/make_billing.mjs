// Generates the synthetic "billing" dataset (eval only, not a site sample): a SaaS company's billing export, from a
// fixed seed. It exists to test the agent on meaning hidden in fields: the values are clean, but what a row *means*
// is only clear from a code, a lookup table or another row.
//   billing_accounts.csv       one row per account. account_type: customer, or internal / test accounts (staff and
//                              QA), which are not customers and pay nothing.
//   billing_subscriptions.csv  plan history: one row per period on a plan and seat count. valid_to is the day the
//                              row stopped applying; 9999-12-31 means it still applies. A row closes on every plan
//                              or seat change, not only on cancellation. Prices are per month, in cents, in the
//                              account's currency (USD or EUR).
//   billing_events.csv         invoices, payments, refunds, credit notes and voids, amounts in cents, all stored as
//                              positive numbers. What each code means is in billing_event_codes.csv. A voided invoice
//                              keeps its INV row; the VOID row points at it (ref_event_id).
//   billing_event_codes.csv    the code lookup.
//   billing_fx_rates.csv       monthly EUR -> USD rates (USD needs no conversion).
// Period: subscriptions from July 2024, billing events January-June 2025, exported 1 July 2025.
// Everything is invented; company names are combinations from short lists.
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
const rand = mulberry32(20261211);
const pick = (a) => a[Math.floor(rand() * a.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const weighted = (pairs) => { let r = rand(); for (const [v, w] of pairs) { if ((r -= w) < 0) return v; } return pairs[0][0]; };

const DAY = 24 * 3600 * 1000;
const day = (y, m, d) => Date.UTC(y, m - 1, d);
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const addMonths = (ms, n) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate()); };
const FOREVER = "9999-12-31";
const END = day(2025, 7, 1); // export date: nothing on or after it
const BILL_START = day(2025, 1, 1);

// Accounts
const A = ["Blue", "North", "Bright", "Silver", "Green", "Red", "Iron", "Swift", "Clear", "Open", "Prime", "Lake", "Stone", "Cloud", "River", "Pine"];
const B = ["Harbor", "Peak", "Field", "Bridge", "Forge", "Wave", "Line", "Point", "Gate", "Works", "Path", "Leaf"];
const C = ["Labs", "Studio", "Systems", "GmbH", "Ltd", "Inc", "Group", "Co", "Analytics", "Digital"];
const COUNTRIES = [["US", 0.33], ["DE", 0.2], ["GE", 0.14], ["GB", 0.1], ["FR", 0.12], ["PL", 0.11]];
const EUR = new Set(["DE", "FR"]);
const names = new Set();
const company = () => { for (;;) { const n = `${pick(A)} ${pick(B)} ${pick(C)}`; if (!names.has(n)) { names.add(n); return n; } } };
const accounts = [];
for (let i = 0; i < 430; i++) {
  const type = i % 31 === 7 ? "internal" : i % 23 === 11 ? "test" : "customer";
  const country = weighted(COUNTRIES);
  accounts.push({ account_id: 3001 + i, company: type === "test" ? `QA ${company()}` : company(), country,
    currency: EUR.has(country) ? "EUR" : "USD", account_type: type });
}

// Plans: price per seat per month, by currency
const PLANS = { starter: { USD: 15, EUR: 14, seats: [1, 5] }, team: { USD: 30, EUR: 28, seats: [3, 20] }, business: { USD: 55, EUR: 50, seats: [10, 80] } };
const NEXT = { starter: "team", team: "business" };
const price = (acc, plan, seats) => (acc.account_type === "customer" ? seats * PLANS[plan][acc.currency] * 100 : 0);

// Subscription histories. Changes happen on the billing anniversary (the start day of the month, at most the 28th).
const subs = [];
for (const acc of accounts) {
  const start = day(2024, 7, 1) + int(0, 360) * DAY;
  const d0 = new Date(start); if (d0.getUTCDate() > 28) continue; // no subscription at all: signed up, never paid
  acc.created_on = ymd(start - int(0, 20) * DAY);
  if (acc.account_type === "customer" && rand() < 0.06) continue; // a few customers never subscribed
  let plan = weighted([["starter", 0.45], ["team", 0.4], ["business", 0.15]]);
  let seats = int(...PLANS[plan].seats);
  let from = start;
  let t = addMonths(start, 1);
  for (; t < END; t = addMonths(t, 1)) {
    if (acc.account_type !== "customer") continue;
    const r = rand();
    if (r < 0.022) break; // cancelled
    if (r < 0.05 && NEXT[plan]) { // moved to a higher plan
      subs.push({ acc, plan, seats, from, to: t }); plan = NEXT[plan]; seats = Math.max(seats, PLANS[plan].seats[0]) + int(0, 3); from = t;
    } else if (r < 0.085) { // more or fewer seats on the same plan
      const s = Math.min(PLANS[plan].seats[1], Math.max(PLANS[plan].seats[0], seats + pick([-2, -1, 1, 2, 3, 5])));
      if (s !== seats) { subs.push({ acc, plan, seats, from, to: t }); seats = s; from = t; }
    }
  }
  subs.push({ acc, plan, seats, from, to: t < END ? t : null });
}
for (const acc of accounts) acc.created_on ??= ymd(day(2024, 7, 1) + int(0, 360) * DAY);

// Billing events, January-June 2025: an invoice on each billing day while a subscription applies.
const events = [];
let eid = 900001;
const ev = (acc, at, code, amount, ref = null) => { if (at < END) { const e = { event_id: eid++, account_id: acc.account_id, event_date: ymd(at), event_code: code, amount_cents: Math.round(amount), currency: acc.currency, ref_event_id: ref }; events.push(e); return e; } return null; };
for (const s of subs) {
  if (s.acc.account_type !== "customer") continue;
  for (let t = s.from; t < (s.to ?? END); t = addMonths(t, 1)) {
    if (t < BILL_START) continue;
    const amount = price(s.acc, s.plan, s.seats);
    const inv = ev(s.acc, t, "INV", amount);
    if (!inv) continue;
    const r = rand();
    if (r < 0.035) { // issued with the wrong amount: voided, then reissued correctly
      ev(s.acc, t + int(1, 4) * DAY, "VOID", amount * 1, inv.event_id);
      const fixed = ev(s.acc, t + int(4, 6) * DAY, "INV", amount * 0.9);
      if (fixed && rand() < 0.9) ev(s.acc, t + int(6, 14) * DAY, "PAY", fixed.amount_cents, fixed.event_id);
      continue;
    }
    if (r < 0.96) {
      const pay = ev(s.acc, t + int(0, 12) * DAY, "PAY", amount, inv.event_id);
      if (pay && rand() < 0.025) ev(s.acc, Date.parse(pay.event_date) + int(3, 20) * DAY, "REF", amount * pick([0.5, 1]), inv.event_id);
    }
    if (rand() < 0.03) ev(s.acc, t + int(2, 25) * DAY, "CRN", amount * pick([0.1, 0.2, 0.25]), inv.event_id); // service credit
  }
}
// QA accounts: test invoices with real-looking amounts, each voided the same or next day.
for (const acc of accounts.filter((a) => a.account_type === "test")) {
  for (let k = int(1, 3); k > 0; k--) {
    const t = BILL_START + int(0, 179) * DAY;
    const inv = ev(acc, t, "INV", int(20, 400) * 1000);
    ev(acc, t + int(0, 1) * DAY, "VOID", inv.amount_cents, inv.event_id);
  }
}
// One big mistake: a business customer billed for 10x the seats in April, voided and reissued.
{
  const s = subs.find((x) => x.acc.account_type === "customer" && x.acc.currency === "USD" && x.plan === "business" && x.to === null && x.from < day(2025, 4, 1) && x.seats >= 40);
  const amount = price(s.acc, s.plan, s.seats) * 10;
  const inv = ev(s.acc, day(2025, 4, 3), "INV", amount);
  ev(s.acc, day(2025, 4, 4), "VOID", amount, inv.event_id);
}
events.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.event_id - b.event_id);

const csv = (rows, cols) => [cols.join(","), ...rows.map((r) => cols.map((c) => {
  const v = r[c]; if (v === null || v === undefined) return "";
  const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(","))].join("\n") + "\n";

const dir = path.join(ROOT, "eval/data");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "billing_accounts.csv"), csv(accounts, ["account_id", "company", "country", "currency", "account_type", "created_on"]));
fs.writeFileSync(path.join(dir, "billing_subscriptions.csv"), csv(subs.map((s) => ({
  account_id: s.acc.account_id, plan: s.plan, seats: s.seats, monthly_price_cents: price(s.acc, s.plan, s.seats),
  currency: s.acc.currency, valid_from: ymd(s.from), valid_to: s.to ? ymd(s.to) : FOREVER,
})).sort((a, b) => a.account_id - b.account_id || a.valid_from.localeCompare(b.valid_from)),
["account_id", "plan", "seats", "monthly_price_cents", "currency", "valid_from", "valid_to"]));
fs.writeFileSync(path.join(dir, "billing_events.csv"), csv(events, ["event_id", "account_id", "event_date", "event_code", "amount_cents", "currency", "ref_event_id"]));
fs.writeFileSync(path.join(dir, "billing_event_codes.csv"), csv([
  { code: "INV", description: "Invoice issued to the customer" },
  { code: "PAY", description: "Payment received from the customer for the referenced invoice" },
  { code: "REF", description: "Refund paid back to the customer (stored as a positive amount)" },
  { code: "CRN", description: "Credit note: reduces what the customer owes on the referenced invoice (stored as a positive amount)" },
  { code: "VOID", description: "Cancels the referenced invoice, which was never owed; the invoice row itself is kept unchanged" },
], ["code", "description"]));
fs.writeFileSync(path.join(dir, "billing_fx_rates.csv"), csv([
  ["2025-01", 1.035], ["2025-02", 1.041], ["2025-03", 1.081], ["2025-04", 1.123], ["2025-05", 1.128], ["2025-06", 1.152],
].map(([month, r]) => ({ month, currency: "EUR", usd_per_unit: r })), ["month", "currency", "usd_per_unit"]));
console.log("accounts", accounts.length, "subscription rows", subs.length, "events", events.length);
