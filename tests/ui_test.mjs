// End-to-end UI test, free: headless Chrome against the local server with the mock model
// (scripts/dev_server.mjs --mock). Uses the real in-browser DuckDB, loaded from the CDN.
// Run: node tests/ui_test.mjs   (it starts and stops the server itself)
import { spawn } from "node:child_process";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { ROOT } from "../eval/lib/duck.js";

const PORT = 8799;
const server = spawn(process.execPath, [path.join(ROOT, "scripts/dev_server.mjs"), "--mock"], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
const rejected = [];
server.stdout.on("data", (d) => { if (/REJECTED/.test(d)) rejected.push(String(d).trim()); });
await new Promise((r) => server.stdout.once("data", r));

const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
const errors = [];
// Anything the Content-Security-Policy blocks is reported as an error.
await page.evaluateOnNewDocument(() => document.addEventListener("securitypolicyviolation", (e) => console.error(`CSP blocked ${e.blockedURI} (${e.violatedDirective})`)));
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on("response", (r) => { if (r.status() >= 400 && !/favicon\.ico$/.test(r.url()) && !/\/api\/step$/.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "  " + detail}`); if (!ok) failed++; };
const text = (sel) => page.$eval(sel, (e) => e.innerText).catch(() => "");
// Ready for the given table: the status says Ready AND the new table is listed (an old "Ready" doesn't count).
const waitReady = (table) => page.waitForFunction((t) => /Ready/.test(document.getElementById("status").innerText) && document.getElementById("tables").innerText.includes(t), { timeout: 120_000 }, table);
async function ask(q) {
  await page.$eval("#q", (e) => { e.value = ""; });
  await page.type("#q", q);
  await page.click("#go");
  await page.waitForFunction(() => !document.getElementById("answer").hidden && document.getElementById("stop").hidden, { timeout: 60_000 });
}

try {
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "load" });
  await page.click('[data-sample="shop"]');
  await waitReady("shop_orders");
  const tables = await text("#tables");
  check("shop sample loads 3 tables with row counts", /shop_orders\s+5,550 rows/.test(tables) && /shop_products\s+60 rows/.test(tables), tables);
  check("example questions shown", (await page.$$("#examples button")).length === 3);

  await ask("How many rows are there?");
  const ans = await text("#answer");
  check("answer shown with grounded badge", /has 5550 rows/.test(ans) && /Every number in this answer came from a query/.test(ans), ans);
  const trace = await text("#trace");
  check("trace shows the model's note, the table look, the SQL error and the result", /Let me look at the table first/.test(trace) && /Looked at table shop_orders/.test(trace) && /Binder Error/.test(trace) && /5550/.test(trace), trace.slice(0, 400));
  check("chart drawn in the trace and in the answer", (await page.$$("#trace canvas")).length === 1 && (await page.$$("#answer canvas")).length === 1);
  check("cost and steps shown", /3 steps · \d+ s · cost \$0\.\d{4}/.test(ans), ans);

  await ask("ungrounded please");
  check("ungrounded number gets a warning", /Not found in any query result: 12345/.test(await text("#answer")));
  await ask("an answer with no numbers");
  check("no green tick on an answer without numbers", !/Every number in this answer/.test(await text("#answer")) && /Tbilisi/.test(await text("#answer")));
  await ask("this is unanswerable");
  check("unanswerable answer is marked", /can't answer this question/.test(await text("#answer")) && (await page.$eval("#answer", (e) => e.className)).includes("fail"));
  await ask("loop forever");
  check("step limit message", /used all 8 steps/.test(await text("#answer")), await text("#answer"));
  await ask("please refuse");
  check("refusal message", /declined/.test(await text("#answer")));
  await ask("sandbox test");
  const sb = await text("#trace");
  check("browser sandbox: URL read, DROP and SET are refused", /Permission Error/.test(sb) && (sb.match(/Only read-only queries/g) || []).length === 2, sb.slice(0, 600));
  await ask("How many rows now?");
  check("data intact after the forbidden queries", /has 5550 rows/.test(await text("#answer")));

  const input = await page.$("#file");
  await input.uploadFile(path.join(ROOT, "tests/fixtures/visits.csv"));
  await waitReady("visits");
  check("own CSV loads as a table", /visits\s+2 rows/.test(await text("#tables")), await text("#tables"));
  await input.uploadFile(path.join(ROOT, "tests/fixtures/sales.xlsx"));
  check("asking is off while files load", await page.$eval("#go", (e) => e.disabled));
  await waitReady("sales_sales");
  const xt = await text("#tables");
  check("Excel: one table per sheet", /sales_sales\s+2 rows/.test(xt) && /sales_notes\s+1 row\b/.test(xt), xt);
  await ask("Describe it");
  const desc = await page.$eval("#trace details pre", (e) => e.textContent).catch(() => "");
  check("Excel dates arrive as dates", /sold_on DATE/.test(desc), desc);

  await page.setViewport({ width: 390, height: 860 });
  await page.screenshot({ path: path.join(ROOT, "tests/ui_phone.png") });
  check("no sideways scrolling on a phone", !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
  await page.setViewport({ width: 1280, height: 900 });
  await page.screenshot({ path: path.join(ROOT, "tests/ui_desktop.png"), fullPage: true });
  check("every conversation passed the proxy's validator", rejected.length === 0, rejected.join("; "));
  // The Content-Security-Policy must refuse a script from any other site (as an injected one would be).
  await page.evaluate(() => { const x = document.createElement("script"); x.src = "https://example.com/evil.js"; document.head.append(x); });
  await new Promise((r) => setTimeout(r, 500));
  const blocked = errors.filter((e) => /CSP blocked https:\/\/example\.com\/evil\.js/.test(e));
  check("CSP blocks a script from another site", blocked.length === 1, errors.join(" | "));
  const others = errors.filter((e) => !/example\.com\/evil\.js/.test(e)); // Chrome also logs its own message for it
  check("no script errors", others.length === 0, others.join(" | "));
} catch (e) {
  failed++;
  console.log("FAIL (crashed):", e.message);
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} check(s) failed` : "all UI checks passed");
process.exit(failed ? 1 : 0);
