// Screenshots a local page in headless Chrome and reports script errors and horizontal overflow.
// Usage: node scripts/shot.mjs <absolute path or URL> <out.png> <width>
import puppeteer from "puppeteer-core";
const [file, out, w] = process.argv.slice(2);
const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const p = await b.newPage(); const errs = [];
p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
await p.setViewport({ width: Number(w), height: 1000 });
await p.goto(/^https?:/.test(file) ? file : "file://" + file, { waitUntil: "load" });
await new Promise((r) => setTimeout(r, 800));
await p.screenshot({ path: out });
console.log("errors:", errs.filter((e) => !/fonts/.test(e)), "| cards:", await p.$$eval(".card", (c) => c.length), "| overflow:", await p.evaluate(() => document.documentElement.scrollWidth > innerWidth));
await b.close();
