// End-to-end UI test, free: headless Chrome against the local server with the mock model
// (scripts/dev_server.mjs --mock), under the same security headers as production. Uses the real in-browser
// DuckDB, loaded from the CDN. Run: node tests/ui_test.mjs   (it starts and stops the server itself)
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
// The first message of every question the page sends, to check what earlier turns a follow-up carries.
const firstMessages = [];
page.on("request", (req) => {
  if (req.method() !== "POST" || !req.url().endsWith("/api/step")) return;
  try { const m = JSON.parse(req.postData()).messages; if (m.length === 1) firstMessages.push(m[0].content); } catch {}
});
const lastFirst = () => firstMessages.at(-1) || "";
const HEADER = "Earlier in this conversation";
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "  " + detail}`); if (!ok) failed++; };
// textContent, not innerText: collapsed steps and the closed phone drawer still count.
const text = (sel) => page.$eval(sel, (e) => e.textContent).catch(() => "");
const LAST = ".turn:last-of-type";
// Ready for the given table: the status says Ready AND the new table is listed (an old "Ready" doesn't count).
const waitReady = (table) => page.waitForFunction((t) => /Ready/.test(document.getElementById("status").textContent) && document.getElementById("tables").textContent.includes(t), { timeout: 120_000 }, table);
let busyChecked = false;
async function ask(q) {
  const before = (await page.$$(".turn")).length;
  await page.$eval("#q", (e) => { e.value = ""; });
  await page.type("#q", q);
  await page.click("#go");
  if (!busyChecked) {
    busyChecked = true;
    const off = await page.evaluate(() => ["#newchat", "#file", ".ds[data-sample]", "#q"].every((s) => document.querySelector(s).disabled) && !document.getElementById("stop").hidden);
    check("controls are disabled while a question runs", off);
  }
  await page.waitForFunction((n) => document.querySelectorAll(".turn").length > n && document.querySelector(".turn:last-of-type .result")?.childElementCount > 0 && document.getElementById("stop").hidden, { timeout: 60_000 }, before);
}

try {
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "load" });
  check("welcome screen shown before any data", await page.$eval("#welcome", (e) => !e.hidden));
  await page.click('.ds[data-sample="shop"]');
  await waitReady("shop_orders");
  const tables = await text("#tables");
  check("shop sample loads 3 tables with row counts", /shop_orders\s*5,550 rows/.test(tables) && /shop_products\s*60 rows/.test(tables), tables.slice(0, 200));
  check("schema browser lists columns and types", /order_date\s*varchar/.test(tables) && /customer_id\s*bigint/.test(tables), tables.slice(0, 300));
  check("example questions shown", (await page.$$("#examples button")).length === 3);

  await ask("How many rows are there?");
  check("the first question of a chat carries no earlier turns", !lastFirst().includes(HEADER), lastFirst().slice(0, 200));
  const ans = await text(`${LAST} .result`);
  check("answer shown with grounded badge", /has 5550 rows/.test(ans) && /Every number came from a query result/.test(ans), ans);
  const work = await text(`${LAST} .work`);
  check("steps show the model's note, the table look, the SQL error and the result", /Let me look at the table first/.test(work) && /Inspected\s*shop_orders/.test(work) && /Binder Error/.test(work) && /5550/.test(work), work.slice(0, 400));
  check("chart drawn in the answer", (await page.$$(`${LAST} .result canvas`)).length === 1);
  check("steps, time and cost shown", /Worked for 3 steps · \d+ s · \$0\.\d{4}/.test(work), work.slice(0, 120));
  check("steps collapse when the answer is done", await page.$eval(`${LAST} .work`, (e) => !e.open));
  check("evidence SQL is highlighted", (await page.$$(`${LAST} .sqlbox pre.sql .k`)).length > 0);

  await ask("ungrounded please");
  const f2 = lastFirst();
  check("follow-up: the 2nd question carries the 1st question, answer and SQL",
    f2.startsWith(HEADER) && f2.includes("Q: How many rows are there?\nA: The table shop_orders has 5550 rows.\nSQL: SELECT count(*) AS n FROM shop_orders") && f2.includes("New question: ungrounded please"), f2.slice(0, 500));
  check("ungrounded number gets a warning", /Not found in any query result: 12345/.test(await text(`${LAST} .result`)));
  check("a 2nd question is added below the 1st", (await page.$$(".turn")).length === 2);
  await ask("an answer with no numbers");
  check("no green tick on an answer without numbers", !/Every number came/.test(await text(`${LAST} .result`)) && /Tbilisi/.test(await text(`${LAST} .result`)));
  await ask("this is unanswerable");
  check("unanswerable answer is marked", /can't answer this question/.test(await text(`${LAST} .result`)) && (await page.$$(`${LAST} .pill.no`)).length === 1);
  await ask("loop forever");
  check("step limit message", /used all 8 steps/.test(await text(`${LAST} .result`)), await text(`${LAST} .result`));
  await ask("please refuse");
  const f6 = lastFirst();
  check("follow-up: a failed turn is kept as (no answer), and only the last 4 turns are sent",
    f6.includes("Q: loop forever\nA: (no answer)") && !f6.includes("How many rows are there?") && (f6.match(/\nQ: /g) || []).length === 4, f6.slice(0, 600));
  check("refusal message", /declined/.test(await text(`${LAST} .result`)));
  await ask("sandbox test");
  const sb = await text(`${LAST} .work`);
  check("browser sandbox: URL read, DROP and SET are refused", /Permission Error/.test(sb) && (sb.match(/Only read-only queries/g) || []).length === 2, sb.slice(0, 600));
  await ask("How many rows now?");
  check("data intact after the forbidden queries", /has 5550 rows/.test(await text(`${LAST} .result`)));

  await page.click("#newchat");
  check("New chat empties the thread", (await page.$$(".turn")).length === 0 && await page.$eval("#suggest", (e) => !e.hidden));

  const input = await page.$("#file");
  await input.uploadFile(path.join(ROOT, "tests/fixtures/visits.csv"));
  await waitReady("visits");
  check("own CSV loads as a table", /visits\s*2 rows/.test(await text("#tables")), await text("#tables"));
  await ask("Describe it");
  check("New chat forgets earlier turns", !lastFirst().includes(HEADER), lastFirst().slice(0, 200));
  await input.uploadFile(path.join(ROOT, "tests/fixtures/sales.xlsx"));
  check("asking is off while files load", await page.$eval("#go", (e) => e.disabled));
  await waitReady("sales_sales");
  const xt = await text("#tables");
  check("Excel: one table per sheet", /sales_sales\s*2 rows/.test(xt) && /sales_notes\s*1 row(?!s)/.test(xt), xt.slice(0, 200));
  check("switching data adds a divider to the thread", /Switched to sales\.xlsx/.test(await text("#thread")));
  await ask("Describe it");
  check("loading other data forgets earlier turns", !lastFirst().includes(HEADER) && /Follow-ups start fresh/.test(await text("#thread")), lastFirst().slice(0, 200));
  const desc = await text(`${LAST} .step pre`);
  check("Excel dates arrive as dates", /sold_on DATE/.test(desc), desc.slice(0, 200));

  await input.uploadFile(path.join(ROOT, "tests/fixtures/orders.json"));
  await waitReady("orders");
  const jt = await text("#tables");
  check("JSON: a {\"data\": [...]} file loads as its records", /orders\s*2 rows/.test(jt), jt.slice(0, 200));
  await ask("Describe it");
  const jdesc = await text(`${LAST} .step pre`);
  check("JSON: nested objects arrive as STRUCT columns", /customer STRUCT/.test(jdesc) && /day DATE/.test(jdesc), jdesc.slice(0, 300));

  await page.click('.ds[data-sample="support"]');
  await waitReady("support_agents");
  const st = await text("#tables");
  check("helpdesk sample: JSON export and JSON lines load as 2 tables", /support_tickets\s*3,124 rows/.test(st) && /support_agents\s*12 rows/.test(st), st.slice(0, 200));
  check("helpdesk sample: its example questions are shown", (await page.$$("#examples button")).length === 3 && /first response/.test(await text("#examples")));
  await ask("suggest a follow-up");
  const turnsBefore = (await page.$$(".turn")).length;
  const yes = await page.$(`${LAST} .offer .yes`);
  check("the agent's offer is shown with a Yes button", !!yes && /Should I split that by status\?/.test(await text(`${LAST} .offer`)));
  if (yes) await yes.click();
  await page.waitForFunction((n) => document.querySelectorAll(".turn").length > n && document.getElementById("stop").hidden && document.querySelector(".turn:last-of-type .result")?.childElementCount > 0, { timeout: 60_000 }, turnsBefore);
  const fy = lastFirst();
  check("Yes sends the reply, and the next run sees what was offered",
    /Yes, do that\./.test(await text(`${LAST} .bubble`)) && fy.includes("Offered: Should I split that by status?") && fy.includes("New question: Yes, do that."), fy.slice(-400));
  check("only the latest offer can be accepted", (await page.$$(".turn:not(:last-of-type) .offer .yes")).length === 0);

  await page.click("header [data-open-about]");
  check("About dialog opens", await page.$eval("#about", (e) => e.open));
  await page.keyboard.press("Escape");
  check("About dialog closes with Escape", await page.$eval("#about", (e) => !e.open));

  await page.setViewport({ width: 390, height: 860 });
  await page.screenshot({ path: path.join(ROOT, "tests/ui_phone.png") });
  check("no sideways scrolling on a phone", !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
  await page.click("#menu");
  check("phone: the menu opens the data drawer", await page.$eval("#sidebar", (e) => e.classList.contains("open")) && await page.$eval("#menu", (e) => e.getAttribute("aria-expanded") === "true"));
  await page.keyboard.press("Escape");
  check("phone: Escape closes the drawer", await page.$eval("#sidebar", (e) => !e.classList.contains("open")));
  await page.setViewport({ width: 1280, height: 900 });
  await page.screenshot({ path: path.join(ROOT, "tests/ui_desktop.png"), fullPage: true });
  check("every conversation passed the proxy's validator", rejected.length === 0, rejected.join("; "));
  // The Content-Security-Policy must refuse a script from any other site (as an injected one would be).
  await page.evaluate(() => { const x = document.createElement("script"); x.src = "https://example.com/evil.js"; document.head.append(x); });
  await new Promise((r) => setTimeout(r, 500));
  const blocked = errors.filter((e) => /CSP blocked https:\/\/example\.com\/evil\.js/.test(e));
  check("CSP blocks a script from another site", blocked.length === 1, errors.join(" | "));
  const others = errors.filter((e) => !/example\.com\/evil\.js/.test(e)); // Chrome also logs its own message for it
  check("no script errors and no other CSP blocks", others.length === 0, others.join(" | "));
} catch (e) {
  failed++;
  console.log("FAIL (crashed):", e.message);
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} check(s) failed` : "all UI checks passed");
process.exit(failed ? 1 : 0);
