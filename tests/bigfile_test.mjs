// Big-file test, free: loads 1, 3, 6 and 12 months of NYC taxi trips (one Parquet file each, built by
// scripts/make_big.mjs) into the page through the file input, with the mock model. For each file: time to load,
// rows, the page's JS memory, and how long one full scan takes (average fare by hour over every row).
// Run: node tests/bigfile_test.mjs [url]   (default: starts the local mock server)
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { ROOT } from "../eval/lib/duck.js";

const PORT = 8798;
const server = spawn(process.execPath, [path.join(ROOT, "scripts/dev_server.mjs"), "--mock"], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => server.stdout.once("data", r));
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, protocolTimeout: 900_000 });

const results = [];
for (const n of [1, 3, 6, 12]) {
  const file = path.join(ROOT, `data/raw/big/taxi_${n}_months.parquet`);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "load" });
  const cdp = await page.createCDPSession();
  await cdp.send("Performance.enable");
  const t0 = Date.now();
  await (await page.$("#file")).uploadFile(file);
  let loaded = false;
  try {
    await page.waitForFunction(() => /Ready|Couldn't/.test(document.getElementById("status").innerText), { timeout: 600_000 });
    loaded = /Ready/.test(await page.$eval("#status", (e) => e.innerText));
  } catch { /* timeout */ }
  const loadS = (Date.now() - t0) / 1000;
  const status = await page.$eval("#status", (e) => e.innerText).catch(() => "?");
  const tables = await page.$eval("#tables .tbl summary", (e) => e.textContent).catch(() => "");
  let askS = null, answer = "";
  if (loaded) {
    const t1 = Date.now();
    await page.type("#q", "full scan: average fare by hour");
    await page.click("#go");
    await page.waitForFunction(() => document.querySelector(".turn:last-of-type .result")?.childElementCount > 0 && document.getElementById("stop").hidden, { timeout: 600_000 });
    askS = (Date.now() - t1) / 1000;
    answer = await page.$eval(".turn:last-of-type .work", (e) => e.textContent.match(/Ran a query · [\d,]+ rows?/)?.[0] || e.textContent.slice(0, 300)).catch(() => "");
  }
  // JS heap of the page itself, from Chrome's metrics (DuckDB runs in a Web Worker, not counted here).
  const { metrics } = await cdp.send("Performance.getMetrics").catch(() => ({ metrics: [] }));
  const heap = metrics.find((m) => m.name === "JSHeapUsedSize")?.value;
  const r = { months: n, fileMB: Math.round(fs.statSync(file).size / 1e6), loaded, loadS: +loadS.toFixed(1), askS: askS && +askS.toFixed(1), tables, status, answer, pageHeapMB: heap && Math.round(heap / 1e6), errors };
  console.log(JSON.stringify(r));
  results.push(r);
  await page.close();
}
await browser.close();
server.kill();
fs.writeFileSync(path.join(ROOT, "eval/bigfile_results.json"), JSON.stringify({ date: new Date().toISOString().slice(0, 10), results }, null, 1) + "\n");
