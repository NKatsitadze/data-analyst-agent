// The page: load data into in-browser DuckDB, run the agent (web/agent/agent.js) with each model call going
// through /api/step, and show each question as a chat turn whose steps appear as they happen. Rendering helpers
// live in ui.js. Text from the data or the model is only ever set as text, never as markup.
import { runAgent } from "./agent/agent.js";
import { MAX_HISTORY, MAX_OFFER, MAX_QUESTION, YES_REPLY } from "./agent/prompt.js";
import { MAX_STEPS } from "./agent/request.js";
import { SUPPORTED } from "./agent/sql.js";
import { openFiles } from "./db.js";
import { drawChart, el, highlightSql, icon, renderNote, renderStep, renderText } from "./ui.js";

const $ = (id) => document.getElementById(id);

const SAMPLES = {
  taxi: {
    label: "NYC taxi trips",
    files: ["taxi_trips.parquet", "taxi_zones.csv"],
    source: "NYC Taxi & Limousine Commission yellow taxi trips, January 2024: a random 200,000-trip sample, plus the zone lookup table.",
    starter: "How does the average fare change by hour of the day?",
    examples: ["How does the average fare change by hour of the day?", "Which borough has the highest average tip?", "What share of trips start at an airport?"],
  },
  owid: {
    label: "CO₂ by country",
    files: ["owid_co2.csv"],
    source: "Our World in Data, CO₂ and greenhouse gas emissions (CC BY 4.0). Rows include regions and income groups as well as countries.",
    starter: "Which countries cut their CO2 emissions the most between 1990 and 2022?",
    examples: ["How did Georgia's CO2 emissions change between 1990 and 2022?", "Which 5 countries emitted the most CO2 per person in 2022?", "Show coal, oil and gas emissions for India over time"],
  },
  shop: {
    label: "Messy online shop",
    files: ["shop_orders.csv", "shop_customers.csv", "shop_products.csv"],
    source: "An invented shop, deliberately messy: duplicate rows, dates in two formats, inconsistent category spelling.",
    starter: "What were monthly sales of completed orders in 2024?",
    examples: ["What were monthly sales of completed orders in 2024?", "Which product category has the highest refund rate?", "Which city's customers spend the most per order?"],
  },
  support: {
    label: "Helpdesk tickets",
    files: ["support_tickets.json", "support_agents.jsonl"],
    source: "An invented helpdesk export in JSON: tickets with a nested customer, tags and a thread of messages, plus agents as JSON lines. Messy: repeated tickets, priority in mixed case, internal notes among the replies.",
    starter: "How does the time to first response differ by channel?",
    examples: ["How does the time to first response differ by channel?", "Show the number of tickets created each week", "How does the satisfaction rating differ by customer plan?"],
  },
};

const FAIL = {
  step_limit: `The agent used all ${MAX_STEPS} steps without reaching an answer. Try a narrower question.`,
  no_answer: "The agent stopped without giving an answer. Try rephrasing the question.",
  refusal: "The model declined this request.",
  max_tokens: "The answer got too long and was cut off. Try a narrower question.",
  stopped: "Stopped.",
};

let data = null; // {tables, db, close, label}
let controller = null; // set while a question runs
let loading = false;
let turns = 0;
// Earlier turns of this chat, [{question, answer, sql, ok, offer, checked}], so follow-ups work. Page memory only; cleared by New
// chat and by loading other data.
let history = [];
const charts = [];

// ---------- icons in the static HTML ----------
for (const e of document.querySelectorAll("[data-icon]")) e.insertAdjacentHTML("afterbegin", icon(e.dataset.icon));

// ---------- state of the controls ----------
function setStatus(text) { $("status").textContent = text; }

function refresh() {
  const busy = loading || !!controller;
  for (const b of document.querySelectorAll("[data-sample], #examples button, .offer button")) b.disabled = busy;
  $("file").disabled = busy;
  $("upload").classList.toggle("busy", busy);
  $("newchat").disabled = busy || turns === 0;
  $("q").disabled = busy || !data;
  $("go").disabled = busy || !data;
  $("q").placeholder = data ? "Ask a question or a follow-up…" : "Load data to start";
  $("welcome").hidden = !!data || turns > 0;
  $("suggest").hidden = !data || turns > 0;
}

function setDataset(label, tables) {
  const rows = tables.reduce((a, t) => a + t.rows, 0);
  const crumb = $("crumb");
  crumb.textContent = label;
  crumb.append(el("small", "", `${tables.length} table${tables.length === 1 ? "" : "s"} · ${rows.toLocaleString("en-US")} rows`));
  const box = $("tables");
  box.replaceChildren();
  for (const t of tables) {
    const d = el("details", "tbl");
    const s = el("summary");
    s.insertAdjacentHTML("beforeend", icon("chevron", "chev"));
    s.append(el("span", "name", t.name), el("span", "rows", `${t.rows.toLocaleString("en-US")} row${t.rows === 1 ? "" : "s"}`));
    const ul = el("ul", "cols");
    for (const c of t.columns || []) { const li = el("li"); li.append(el("span", "c", c.name), el("span", "t", c.type.toLowerCase())); ul.append(li); }
    d.append(s, ul);
    box.append(d);
  }
}

// ---------- loading data ----------
async function fetchBlob(url, label) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download ${label}`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    setStatus(`Downloading ${label}: ${(got / 1e6).toFixed(1)}${total ? ` of ${(total / 1e6).toFixed(1)}` : ""} MB`);
  }
  return new Blob(parts);
}

// Excel files become one CSV per sheet, with dates written as dates (YYYY-MM-DD).
async function excelToCsv(name, bytes) {
  setStatus("Reading the Excel file…");
  const XLSX = await import("./vendor/xlsx-0.20.3.mjs"); // SheetJS CE (Apache 2.0), hosted here so no third party serves it
  const wb = XLSX.read(bytes, { cellDates: true });
  const base = name.replace(/\.[^.]*$/, "");
  return wb.SheetNames.map((sheet) => ({
    name: wb.SheetNames.length > 1 ? `${base} ${sheet}.csv` : `${base}.csv`,
    blob: new Blob([XLSX.utils.sheet_to_csv(wb.Sheets[sheet], { dateNF: "yyyy-mm-dd", blankrows: false })]),
  }));
}

// getFiles() downloads or reads the files; the database is only replaced once that worked.
async function load(label, source, examples, getFiles, sampleKey = null) {
  if (loading || controller) return;
  loading = true;
  refresh();
  closeDrawer();
  try {
    const files = await getFiles();
    setStatus("Starting the database…");
    const next = await openFiles(files, (m) => m && setStatus(m));
    if (data) await data.close().catch(() => {});
    data = { ...next, label };
    history = [];
    for (const b of document.querySelectorAll(".ds[data-sample]")) b.setAttribute("aria-pressed", String(b.dataset.sample === sampleKey));
    setDataset(label, data.tables);
    $("source").textContent = source;
    $("examples").replaceChildren(...examples.map((e) => el("button", "", e)));
    if (turns > 0) $("thread").append(el("div", "divider", `Switched to ${label}. Follow-ups start fresh.`));
    setStatus("Ready. Ask a question.");
  } catch (e) {
    setStatus(`Couldn't load the data: ${String(e?.message ?? e).split("\n")[0]}`);
  } finally {
    loading = false;
    refresh();
    if (data) $("q").focus();
  }
}

function loadSample(key, prefill = false) {
  const s = SAMPLES[key];
  return load(s.label, s.source, s.examples, async () => {
    const files = [];
    for (const f of s.files) files.push({ name: f, blob: await fetchBlob(`samples/${f}`, f) });
    return files;
  }, key).then(() => { if (prefill && data && !$("q").value) { $("q").value = s.starter; autosize(); } });
}

function loadUserFiles(list) {
  const picked = [...list];
  if (!picked.length) return;
  const bad = picked.find((f) => !SUPPORTED.test(f.name) && !/\.xlsx?$/i.test(f.name));
  if (bad) { setStatus(`${bad.name}: use CSV, Excel, JSON or Parquet.`); return; }
  const label = picked.length === 1 ? picked[0].name : `${picked.length} files`;
  return load(label, `Your files: ${picked.map((f) => f.name).join(", ")}. They stay in this browser.`, [], async () => {
    setStatus("Reading your files…");
    const files = [];
    for (const f of picked) {
      if (/\.xlsx?$/i.test(f.name)) files.push(...await excelToCsv(f.name, new Uint8Array(await f.arrayBuffer())));
      else files.push({ name: f.name, blob: f }); // a File: Parquet is read from disk as needed, the rest copied in
    }
    return files;
  });
}

document.addEventListener("click", (e) => {
  const s = e.target.closest("[data-sample]");
  if (s && !s.disabled) loadSample(s.dataset.sample, s.classList.contains("card-btn"));
});
$("file").addEventListener("change", (e) => { loadUserFiles(e.target.files); e.target.value = ""; });

// Drag and drop anywhere on the page (only drags that carry files).
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
let dragDepth = 0;
window.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; if (!loading && !controller) $("dropzone").hidden = false; });
window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $("dropzone").hidden = true; } });
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $("dropzone").hidden = true;
  if (!loading && !controller) loadUserFiles(e.dataTransfer.files);
});

// ---------- composer ----------
function autosize() {
  const q = $("q");
  q.style.height = "auto";
  q.style.height = `${Math.min(q.scrollHeight, 200)}px`;
  const n = q.value.length;
  $("count").textContent = n > MAX_QUESTION - 100 ? `${n}/${MAX_QUESTION}` : "";
  $("count").classList.toggle("near", n > MAX_QUESTION - 50);
}
$("q").addEventListener("input", autosize);
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("form").requestSubmit(); } });
$("examples").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && !b.disabled) { $("q").value = b.textContent; autosize(); $("q").focus(); } });

// ---------- a turn ----------
const scroller = $("scroller");
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160;
const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

function newTurn(question) {
  const turn = el("article", "turn");
  const user = el("div", "msg user");
  user.append(el("div", "bubble", question));
  const agent = el("div", "msg agent");
  const avatar = el("div", "avatar");
  avatar.innerHTML = icon("sparkles");
  const body = el("div", "body");
  const work = el("details", "work");
  work.open = true;
  const summary = el("summary");
  const lead = el("span", "dot");
  const label = el("span", "work-label shimmer", "Thinking…");
  summary.append(lead, label);
  summary.insertAdjacentHTML("beforeend", icon("chevron", "chev"));
  const steps = el("ol", "steps");
  steps.hidden = true;
  work.append(summary, steps);
  const result = el("div", "result");
  body.append(work, result);
  agent.append(avatar, body);
  turn.append(user, agent);
  $("thread").append(turn);
  return { turn, work, summary, lead, label, steps, result };
}

const TOOL_VERB = { describe_table: "inspecting a table", run_sql: "running a query", make_chart: "drawing a chart", final_answer: "writing the answer" };

function onEventFor(t) {
  return (ev) => {
    const stick = nearBottom();
    if (ev.type === "step") t.label.textContent = `Step ${ev.step} · thinking…`;
    if (ev.type === "model") {
      for (const b of ev.message.content) if (b.type === "text" && b.text.trim()) { t.steps.append(renderNote(b.text.trim())); t.steps.hidden = false; }
      const calls = ev.message.content.filter((b) => b.type === "tool_use");
      if (calls.length) t.label.textContent = `Step ${ev.step} · ${TOOL_VERB[calls.at(-1).name] || "working"}…`;
    }
    if (ev.type === "tool") { t.steps.append(renderStep(ev.call, ev.result)); t.steps.hidden = false; }
    if (stick) toBottom();
  };
}

function finishTurn(t, question, r, seconds) {
  const ok = r.status === "answered";
  // Remembered for follow-ups before anything else, so failed and stopped turns count too ("(no answer)").
  const offer = ok && r.answer.follow_up.length <= MAX_OFFER ? r.answer.follow_up : "";
  const checked = ok && r.answer.answerable && !!r.grounding?.ok; // every number in it came from a query
  history = [...history, { question, answer: r.answer?.answer ?? "", sql: r.answer?.evidence_sql.at(-1) ?? "", ok, offer, checked }].slice(-MAX_HISTORY);
  t.lead.replaceWith(Object.assign(document.createElement("span"), { innerHTML: icon(ok ? "checkCircle" : "alert", ok ? "done" : "") }).firstChild);
  t.label.classList.remove("shimmer");
  t.label.textContent = `Worked for ${r.steps} step${r.steps === 1 ? "" : "s"} · ${seconds.toFixed(0)} s · $${r.cost.toFixed(4)}`;
  t.work.open = false;

  if (!ok) {
    const f = el("div", "fail");
    f.innerHTML = icon("alert");
    f.append(el("span", "", r.status === "error" ? `Something went wrong: ${r.error}` : FAIL[r.status] || r.status));
    t.result.append(f);
    return;
  }
  const a = r.answer;
  t.result.append(renderText(a.answer));
  for (const l of r.log) {
    if (l.name !== "make_chart" || l.isError) continue;
    const box = el("div", "chart");
    t.result.append(box);
    const c = drawChart(box, l.artifact.chart);
    if (c) charts.push(c);
  }
  const foot = el("div", "answer-foot");
  if (!a.answerable) foot.append(pill("no", "ban", "The data can't answer this question"));
  else if (r.grounding.numbers.length) {
    foot.append(r.grounding.ok ? pill("ok", "checkCircle", "Every number came from a query result")
      : pill("warn", "alert", `Not found in any query result: ${[...new Set(r.grounding.numbers.filter((x) => !x.grounded).map((x) => x.text))].join(", ")}`));
  }
  const copy = el("button", "btn");
  copy.type = "button";
  copy.innerHTML = icon("copy");
  copy.append(el("span", "", "Copy"));
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(a.answer); copy.lastChild.textContent = "Copied"; }
    catch { copy.lastChild.textContent = "Couldn't copy"; }
    setTimeout(() => { copy.lastChild.textContent = "Copy"; }, 1500);
  });
  foot.append(copy);
  t.result.append(foot);
  if (a.evidence_sql.length) {
    const d = el("details", "sqlbox");
    const s = el("summary");
    s.innerHTML = icon("code");
    s.append(el("span", "", `View SQL (${a.evidence_sql.length})`));
    d.append(s, ...a.evidence_sql.map((q) => highlightSql(q)));
    t.result.append(d);
  }
  // Last: the agent's offer (the other reading, or an obvious next step), with a button that answers it. The
  // offer is in the history, so the reply "Yes, do that." makes sense to the next run.
  if (offer) {
    const box = el("div", "offer");
    box.innerHTML = icon("reply");
    box.append(el("span", "", offer));
    const yes = el("button", "btn yes", "Yes, do that");
    yes.type = "button";
    yes.addEventListener("click", () => {
      if (yes.disabled || controller || loading) return;
      $("q").value = YES_REPLY;
      $("form").requestSubmit();
    });
    box.append(yes);
    t.result.append(box);
  }
}

function pill(kind, ic, text) {
  const p = el("span", `pill ${kind}`);
  p.innerHTML = icon(ic);
  p.append(el("span", "", text));
  return p;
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
  if (!question || !data || controller || loading) return;
  if (question.length > MAX_QUESTION) { setStatus(`Please keep the question under ${MAX_QUESTION} characters.`); return; }
  $("q").value = "";
  autosize();
  turns++;
  controller = new AbortController();
  refresh();
  $("go").hidden = true;
  $("stop").hidden = false;
  setStatus("Working…");
  for (const b of document.querySelectorAll(".offer button")) b.remove(); // only the latest offer can be accepted
  const t = newTurn(question);
  toBottom();
  const t0 = performance.now();
  try {
    const r = await runAgent({
      question, tables: data.tables.map((x) => x.name), db: data.db, history, onEvent: onEventFor(t), signal: controller.signal,
      callModel: (messages) => callModel(messages, controller.signal),
    });
    const stick = nearBottom();
    finishTurn(t, question, r, (performance.now() - t0) / 1000);
    if (stick) toBottom();
    setStatus("");
  } finally {
    controller = null;
    $("go").hidden = false;
    $("stop").hidden = true;
    refresh();
    $("q").focus();
  }
});
$("stop").addEventListener("click", () => controller?.abort());

$("newchat").addEventListener("click", () => {
  if (controller || loading) return;
  for (const c of charts.splice(0)) c.destroy();
  for (const n of [...$("thread").children]) if (n.id !== "welcome" && n.id !== "suggest") n.remove();
  turns = 0;
  history = [];
  refresh();
  $("q").focus();
});

// ---------- drawer (phones) and about ----------
function openDrawer() {
  $("sidebar").classList.add("open");
  $("backdrop").hidden = false;
  $("menu").setAttribute("aria-expanded", "true");
  $("sidebar").querySelector("button, label")?.focus();
}
function closeDrawer() {
  if (!$("sidebar").classList.contains("open")) return;
  $("sidebar").classList.remove("open");
  $("backdrop").hidden = true;
  $("menu").setAttribute("aria-expanded", "false");
  $("menu").focus();
}
$("menu").addEventListener("click", openDrawer);
$("close-side").addEventListener("click", closeDrawer);
$("backdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

const about = $("about");
for (const b of document.querySelectorAll("[data-open-about]")) b.addEventListener("click", () => { closeDrawer(); about.showModal(); });
$("about-close").addEventListener("click", () => about.close());
about.addEventListener("click", (e) => { if (e.target === about) about.close(); });

refresh();
