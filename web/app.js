// The page: load data into in-browser DuckDB, run the agent (web/agent/agent.js) with each model call going
// through /api/step, and show every step as it happens. Values from the data or the model are always set as
// text (esc / textContent), never as markup.
import { runAgent } from "./agent/agent.js";
import { MAX_QUESTION } from "./agent/prompt.js";
import { MAX_STEPS } from "./agent/request.js";
import { openFiles } from "./db.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const SAMPLES = {
  owid: {
    files: ["owid_co2.csv"],
    source: "Our World in Data, CO₂ and greenhouse gas emissions (CC BY 4.0). Rows include regions and income groups as well as countries.",
    examples: ["How did Georgia's CO2 emissions change between 1990 and 2022?", "Which 5 countries emitted the most CO2 per person in 2022?", "Show coal, oil and gas emissions for India over time"],
  },
  taxi: {
    files: ["taxi_trips.parquet", "taxi_zones.csv"],
    source: "NYC Taxi & Limousine Commission, yellow taxi trips, January 2024: a random 200,000-trip sample, plus the zone lookup table.",
    examples: ["How does the average fare change by hour of the day?", "Which borough has the highest average tip?", "What share of trips start at an airport?"],
  },
  shop: {
    files: ["shop_orders.csv", "shop_customers.csv", "shop_products.csv"],
    source: "An invented shop, deliberately messy: duplicate rows, dates in two formats, inconsistent category spelling.",
    examples: ["What were monthly sales of completed orders in 2024?", "Which product category has the highest refund rate?", "Which city's customers spend the most per order?"],
  },
};

let data = null; // {tables, db, close}
let controller = null;
const charts = [];

// Loading new data replaces the database, so asking is off from the very first moment of a load.
function startLoading(msg) { $("q").disabled = $("go").disabled = true; setStatus(msg, true); }

function setStatus(text, busy = false) { $("status").innerHTML = (busy ? '<span class="spin" aria-hidden="true"></span>' : "") + esc(text); }

async function fetchBlob(url, label) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download ${label}`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    setStatus(`Downloading ${label}: ${(got / 1e6).toFixed(1)}${total ? ` of ${(total / 1e6).toFixed(1)}` : ""} MB`, true);
  }
  return new Blob(parts);
}

// Excel files become one CSV per sheet, with dates written as dates (YYYY-MM-DD).
async function excelToCsv(name, bytes) {
  setStatus("Reading the Excel file…", true);
  const XLSX = await import("./vendor/xlsx-0.20.3.mjs") // SheetJS CE (Apache 2.0), hosted here so no third party serves it;
  const wb = XLSX.read(bytes, { cellDates: true });
  const base = name.replace(/\.[^.]*$/, "");
  return wb.SheetNames.map((sheet) => ({
    name: wb.SheetNames.length > 1 ? `${base} ${sheet}.csv` : `${base}.csv`,
    blob: new Blob([XLSX.utils.sheet_to_csv(wb.Sheets[sheet], { dateNF: "yyyy-mm-dd", blankrows: false })]),
  }));
}

async function load(files, source = "", examples = []) {
  $("q").disabled = $("go").disabled = true;
  $("tables").innerHTML = ""; $("examples").innerHTML = ""; $("source").textContent = "";
  try {
    if (data) { await data.close(); data = null; }
    setStatus("Starting the database…", true);
    data = await openFiles(files, (m) => setStatus(m, !!m));
    $("tables").innerHTML = data.tables.map((t) => `<div><code>${esc(t.name)}</code><span>${t.rows.toLocaleString("en-US")} row${t.rows === 1 ? "" : "s"}</span></div>`).join("");
    $("source").textContent = source;
    $("examples").innerHTML = examples.map((e) => `<button type="button">${esc(e)}</button>`).join("");
    $("q").disabled = $("go").disabled = false;
    setStatus("Ready. Ask a question.");
    $("q").focus();
  } catch (e) {
    setStatus(`Couldn't load the data: ${e.message}`);
  }
}

document.querySelector(".samples").addEventListener("click", async (e) => {
  const b = e.target.closest(".sample"); if (!b || controller) return;
  for (const x of document.querySelectorAll(".sample")) x.setAttribute("aria-pressed", x === b);
  const s = SAMPLES[b.dataset.sample];
  startLoading("Downloading the sample…");
  try {
    const files = [];
    for (const f of s.files) files.push({ name: f, blob: await fetchBlob(`samples/${f}`, f) });
    await load(files, s.source, s.examples);
  } catch (err) { setStatus(err.message); }
});

async function loadUserFiles(list) {
  if (!list.length || controller) return;
  for (const x of document.querySelectorAll(".sample")) x.setAttribute("aria-pressed", "false");
  startLoading("Reading your files…");
  const files = [];
  for (const f of list) {
    if (/\.xlsx?$/i.test(f.name)) files.push(...await excelToCsv(f.name, new Uint8Array(await f.arrayBuffer())));
    else if (/\.(csv|tsv|txt|parquet)$/i.test(f.name)) files.push({ name: f.name, blob: f }); // a File: read from disk as needed
    else { setStatus(`${f.name}: use CSV, Parquet or Excel.`); return; }
  }
  await load(files, `Your files: ${[...list].map((f) => f.name).join(", ")}. They stay in this browser.`);
}
$("file").addEventListener("change", (e) => loadUserFiles(e.target.files));
const drop = $("drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); loadUserFiles(e.dataTransfer.files); });
$("examples").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { $("q").value = b.textContent; $("q").focus(); } });
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("form").requestSubmit(); } });

// ---------- rendering ----------
function resultTable(a) {
  if (!a?.columns) return "";
  const num = (v) => v !== null && v !== "" && !Number.isNaN(Number(v));
  const head = `<tr>${a.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>`;
  const body = a.rows.slice(0, 20).map((r) => `<tr>${r.map((v) => `<td class="${num(v) ? "n" : ""}">${v === null ? "<i>null</i>" : esc(v)}</td>`).join("")}</tr>`).join("");
  const more = a.total > Math.min(20, a.rows.length) ? `<div class="small">${a.total.toLocaleString("en-US")} rows in total${a.rows.length < a.total ? " (the agent saw the first 50)" : ""}</div>` : "";
  return `<div class="scroll"><table>${head}${body}</table></div>${more}`;
}

// Theme colours as rgb(): the CSS variables use light-dark(), which only an element's computed colour resolves.
function cssColor(v) {
  const probe = document.createElement("span");
  probe.style.color = `var(${v})`; document.body.append(probe);
  const c = getComputedStyle(probe).color; probe.remove();
  return c;
}

function drawChart(box, c) {
  if (!window.Chart) { box.textContent = "(chart library didn't load)"; return; }
  const ink = cssColor("--mut"), sl = cssColor("--sl");
  const canvas = document.createElement("canvas"); box.append(canvas);
  const pie = c.type === "pie";
  const palette = [sl, "#e3120b", "#8a6d3b", "#5b8c5a", "#7a5c99", "#c27c0e", "#3d7f86", "#a05a6c"];
  const dataset = c.type === "scatter"
    ? { label: c.yName, data: c.labels.map((x, i) => ({ x: Number(x), y: c.values[i] })), backgroundColor: sl }
    : { label: c.yName, data: c.values, backgroundColor: pie ? c.labels.map((_, i) => palette[i % palette.length]) : sl, borderColor: sl, pointRadius: c.values.length > 60 ? 0 : 3, tension: 0 };
  charts.push(new window.Chart(canvas, {
    type: c.type, data: { labels: c.type === "scatter" ? undefined : c.labels, datasets: [dataset] },
    options: {
      maintainAspectRatio: false, animation: false,
      plugins: { legend: { display: pie, labels: { color: ink } }, title: { display: true, text: c.title, color: ink, font: { size: 14, weight: "600" } } },
      scales: pie ? {} : { x: { ticks: { color: ink, maxRotation: 0, autoSkip: true }, title: { display: true, text: c.xName, color: ink } }, y: { ticks: { color: ink }, title: { display: true, text: c.yName, color: ink } } },
    },
  }));
}

let stepEl = null;
function onEvent(ev) {
  if (ev.type === "step") {
    stepEl = document.createElement("li"); stepEl.className = "step";
    stepEl.innerHTML = `<div class="h"><span class="spin" aria-hidden="true"></span>Step ${ev.step} of up to ${MAX_STEPS}: thinking…</div>`;
    $("steps").append(stepEl);
    setStatus(`Step ${ev.step}: the model is deciding what to do…`, true);
  }
  if (ev.type === "model") {
    stepEl.querySelector(".h").textContent = `Step ${ev.step}`;
    for (const b of ev.message.content) if (b.type === "text" && b.text.trim()) {
      const n = document.createElement("p"); n.className = "note"; n.textContent = b.text.trim(); stepEl.append(n);
    }
    if (ev.message.content.some((b) => b.type === "tool_use" && b.name === "final_answer")) {
      const f = document.createElement("div"); f.className = "call"; f.innerHTML = '<div class="what">Gave the final answer</div>'; stepEl.append(f);
    }
    setStatus(`Step ${ev.step}: running tools…`, true);
  }
  if (ev.type === "tool") {
    const { call, result: r } = ev;
    const el = document.createElement("div"); el.className = "call";
    if (call.name === "describe_table") el.innerHTML = `<div class="what">Looked at table <code>${esc(call.input.table)}</code></div><details><summary>What it saw</summary><pre>${esc(r.content)}</pre></details>`;
    if (call.name === "run_sql") el.innerHTML = `<div class="what">Ran a query</div><pre>${esc(call.input.sql)}</pre>${r.isError ? `<pre class="err">${esc(r.content)}</pre>` : resultTable(r.artifact)}`;
    if (call.name === "make_chart") {
      el.innerHTML = `<div class="what">Drew a chart</div>${r.isError ? `<pre class="err">${esc(r.content)}</pre>` : ""}`;
      if (!r.isError) { const box = document.createElement("div"); box.className = "chart"; el.append(box); drawChart(box, r.artifact.chart); }
    }
    stepEl.append(el);
  }
}

const FAIL = {
  step_limit: `The agent used all ${MAX_STEPS} steps without reaching an answer. Try a narrower question.`,
  no_answer: "The agent stopped without giving an answer. Try rephrasing the question.",
  refusal: "The model declined this request.",
  max_tokens: "The model's reply got too long and was cut off. Try a narrower question.",
  stopped: "Stopped.",
};

function showResult(r, seconds) {
  const box = $("answer"); box.hidden = false; box.innerHTML = "";
  const a = r.answer;
  const meta = `${r.steps} step${r.steps === 1 ? "" : "s"} · ${seconds.toFixed(0)} s · cost $${r.cost.toFixed(4)}`;
  if (r.status !== "answered") {
    box.className = "answer fail";
    box.innerHTML = `<h2>No answer</h2><p class="text">${esc(r.status === "error" ? `Something went wrong: ${r.error}` : FAIL[r.status] || r.status)}</p><div class="meta">${esc(meta)}</div>`;
    return;
  }
  box.className = "answer" + (a.answerable ? "" : " fail");
  const g = r.grounding;
  const badge = !a.answerable ? `<span class="badge warn">The data can't answer this question</span>`
    : !g.numbers.length ? "" // nothing to check: no green tick on an answer without numbers
    : g.ok ? `<span class="badge ok">✓ Every number in this answer came from a query result</span>`
      : `<span class="badge warn">⚠ Not found in any query result: ${esc(g.numbers.filter((x) => !x.grounded).map((x) => x.text).join(", "))}</span>`;
  box.innerHTML = `<h2>Answer</h2><p class="text"></p>${badge}`;
  box.querySelector(".text").textContent = a.answer;
  for (const l of r.log) if (l.name === "make_chart" && !l.isError) { const c = document.createElement("div"); c.className = "chart"; box.append(c); drawChart(c, l.artifact.chart); }
  if (a.evidence_sql.length) {
    const d = document.createElement("details");
    d.innerHTML = `<summary>The SQL behind this answer</summary>${a.evidence_sql.map((s) => `<pre>${esc(s)}</pre>`).join("")}`;
    box.append(d);
  }
  const m = document.createElement("div"); m.className = "meta"; m.textContent = meta; box.append(m);
}

async function callModel(messages, signal) {
  const res = await fetch("api/step", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }), signal });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `server error ${res.status}`);
  return body;
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const question = $("q").value.trim();
  if (!question || !data || controller) return;
  if (question.length > MAX_QUESTION) { setStatus(`Please keep the question under ${MAX_QUESTION} characters.`); return; }
  for (const c of charts.splice(0)) c.destroy();
  $("steps").innerHTML = ""; $("trace").hidden = false; $("answer").hidden = true;
  controller = new AbortController();
  $("go").disabled = true; $("stop").hidden = false;
  const t0 = performance.now();
  try {
    const r = await runAgent({
      question, tables: data.tables.map((t) => t.name), db: data.db, onEvent, signal: controller.signal,
      callModel: (messages) => callModel(messages, controller.signal),
    });
    showResult(r, (performance.now() - t0) / 1000);
    setStatus(r.status === "answered" ? "Done." : "");
    $("answer").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  } finally {
    for (const s of document.querySelectorAll("#steps .spin")) s.remove();
    controller = null; $("go").disabled = false; $("stop").hidden = true;
  }
});
$("stop").addEventListener("click", () => controller?.abort());
