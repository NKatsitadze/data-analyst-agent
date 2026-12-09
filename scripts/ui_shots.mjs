// Screenshots of the main UI states with the mock model (free), for design review.
// Usage: node scripts/ui_shots.mjs <out dir>
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { ROOT } from "../eval/lib/duck.js";

const OUT = path.resolve(process.argv[2] || "ui-shots");
fs.mkdirSync(OUT, { recursive: true });
const PORT = 8796;
const server = spawn(process.execPath, [path.join(ROOT, "scripts/dev_server.mjs"), "--mock"], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => server.stdout.once("data", r));
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const errors = [];

async function session(theme, width, height) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(`${theme}/${width}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${theme}/${width}: ${m.text()}`); });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle0" });
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const ready = (page, t) => page.waitForFunction((x) => /Ready/.test(document.getElementById("status").innerText) && document.getElementById("tables").textContent.includes(x), { timeout: 120000 }, t);
async function ask(page, q) {
  await page.type("#q", q);
  await page.click("#go");
  await page.waitForFunction(() => document.querySelector(".turn:last-of-type .result")?.childElementCount > 0 && document.getElementById("stop").hidden, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 400));
}

for (const theme of ["light", "dark"]) {
  const p = await session(theme, 1440, 900);
  await shot(p, `${theme}-1-welcome`);
  await p.click('.ds[data-sample="taxi"]');
  await ready(p, "taxi_trips");
  await p.click(".tbl summary");
  await shot(p, `${theme}-2-loaded`);
  await ask(p, "How many trips are there?");
  await shot(p, `${theme}-3-answer`);
  await p.click(".turn:last-of-type .work > summary");
  await p.click(".turn:last-of-type .step details > summary");
  await shot(p, `${theme}-4-steps-open`);
  await ask(p, "ungrounded please");
  await ask(p, "this is unanswerable");
  await ask(p, "please refuse");
  await shot(p, `${theme}-5-states`);
  await p.close();
}
const m = await session("light", 390, 844);
await shot(m, "phone-1-welcome");
await m.click("#menu");
await new Promise((r) => setTimeout(r, 300));
await shot(m, "phone-2-drawer");
await m.click('.ds[data-sample="shop"]');
await ready(m, "shop_orders");
await ask(m, "How many orders?");
await shot(m, "phone-3-answer");
console.log("overflow on phone:", await m.evaluate(() => document.documentElement.scrollWidth > innerWidth));
await m.click("header [data-open-about]");
  await new Promise((r) => setTimeout(r, 300));
await shot(m, "phone-4-about");
await browser.close();
server.kill();
console.log("errors:", errors);
