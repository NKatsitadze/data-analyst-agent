// Rendering for the chat UI. Rule: text from the data or the model is only ever set with textContent (or built
// into elements); innerHTML is used only for static templates and icons. No style="" attributes either: the page's
// Content-Security-Policy blocks them (setting el.style from script is fine).

// Icons: paths from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Contributors.
const PATHS = {
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
  table: '<path d="M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  send: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  stop: '<rect width="12" height="12" x="6" y="6" rx="2" fill="currentColor"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  reply: '<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
};
export const icon = (name, cls = "") =>
  `<svg class="i ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---------- text ----------
// Inline **bold** and `code`, built as elements.
function inline(parent, text) {
  for (const part of String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g)) {
    if (!part) continue;
    if (/^\*\*[^*]+\*\*$/.test(part)) parent.append(el("strong", "", part.slice(2, -2)));
    else if (/^`[^`]+`$/.test(part)) parent.append(el("code", "", part.slice(1, -1)));
    else parent.append(document.createTextNode(part));
  }
}

// Paragraphs and "- " / "* " / "1. " lists from the model's plain text, as elements (never markup).
export function renderText(text) {
  const box = el("div", "prose");
  let list = null;
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      if (!list) { list = el(/^\d/.test(line) ? "ol" : "ul"); box.append(list); }
      const li = el("li"); inline(li, bullet[1]); list.append(li);
    } else if (line) {
      list = null;
      const p = el("p"); inline(p, line); box.append(p);
    } else list = null;
  }
  return box;
}

// ---------- SQL ----------
const KEYWORDS = new Set(("select from where group by order having limit offset as and or not in is null like ilike between case when then else end " +
  "join left right inner outer full cross on using with distinct union all except intersect asc desc nulls first last over partition " +
  "filter qualify cast try_cast true false interval describe summarize exists any values window rows range preceding following current row").split(" "));

export function highlightSql(sql) {
  const pre = el("pre", "sql");
  const code = el("code");
  const re = /(--[^\n]*)|('(?:[^']|'')*')|("(?:[^"]|"")*")|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)(\s*\()?|(\s+)|(.)/g;
  let m;
  while ((m = re.exec(sql))) {
    const [all, comment, str, ident, num, word, call] = m;
    let cls = "";
    if (comment) cls = "c";
    else if (str) cls = "s";
    else if (ident) cls = "";
    else if (num) cls = "n";
    else if (word && KEYWORDS.has(word.toLowerCase())) cls = "k";
    else if (word && call) cls = "f";
    const text = word && call ? word : all;
    code.append(cls ? el("span", cls, text) : document.createTextNode(text));
    if (word && call) code.append(document.createTextNode(call));
  }
  pre.append(code);
  return pre;
}

// ---------- result tables ----------
export function resultTable(a, maxRows = 20) {
  const wrap = el("div", "table-wrap");
  if (!a?.columns) return wrap;
  const t = el("table");
  const head = el("tr");
  for (const c of a.columns) head.append(el("th", "", c));
  const thead = el("thead"); thead.append(head); t.append(thead);
  const body = el("tbody");
  const isNum = (v) => v !== null && v !== "" && !Number.isNaN(Number(v));
  for (const r of a.rows.slice(0, maxRows)) {
    const tr = el("tr");
    for (const v of r) tr.append(v === null ? el("td", "null", "null") : el("td", isNum(v) ? "num" : "", String(v)));
    body.append(tr);
  }
  t.append(body);
  wrap.append(t);
  const shown = Math.min(maxRows, a.rows.length);
  if (a.total > shown) wrap.append(el("div", "table-note", `${shown} of ${a.total.toLocaleString("en-US")} rows${a.rows.length < a.total ? " · the agent saw the first 50" : ""}`));
  return wrap;
}

// ---------- charts ----------
// Theme colours as rgb(): the CSS variables use light-dark(), which only an element's computed colour resolves.
export function cssColor(v) {
  const probe = document.createElement("span");
  probe.style.color = `var(${v})`;
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
}
const withAlpha = (rgb, a) => rgb.replace(/^rgb\((.*)\)$/, `rgba($1, ${a})`);

export function drawChart(box, c) {
  if (!window.Chart) { box.append(el("p", "muted", "(The chart library didn't load.)")); return null; }
  const fg = cssColor("--muted-fg"), grid = cssColor("--border"), accent = cssColor("--accent");
  const palette = ["--accent", "--chart-2", "--chart-3", "--chart-4", "--chart-5", "--chart-6"].map(cssColor);
  const canvas = document.createElement("canvas");
  box.append(canvas);
  const pie = c.type === "pie";
  const dataset = c.type === "scatter"
    ? { label: c.yName, data: c.labels.map((x, i) => ({ x: Number(x), y: c.values[i] })), backgroundColor: accent, pointRadius: 3 }
    : {
      label: c.yName, data: c.values,
      backgroundColor: pie ? c.labels.map((_, i) => palette[i % palette.length]) : c.type === "line" ? withAlpha(accent, 0.12) : accent,
      borderColor: pie ? cssColor("--card") : accent, borderWidth: pie ? 2 : 2, borderRadius: c.type === "bar" ? 4 : 0,
      fill: c.type === "line", pointRadius: c.values.length > 40 ? 0 : 3, pointBackgroundColor: accent, tension: 0.25,
    };
  return new window.Chart(canvas, {
    type: c.type,
    data: { labels: c.type === "scatter" ? undefined : c.labels, datasets: [dataset] },
    options: {
      maintainAspectRatio: false, animation: false,
      font: { family: "Geist, system-ui, sans-serif" },
      plugins: {
        legend: { display: pie, position: "right", labels: { color: fg, boxWidth: 12 } },
        title: { display: true, text: c.title, color: cssColor("--fg"), align: "start", font: { size: 14, weight: "600" }, padding: { bottom: 14 } },
        tooltip: { intersect: false, mode: pie ? "nearest" : "index" },
      },
      scales: pie ? {} : {
        x: { ticks: { color: fg, maxRotation: 0, autoSkip: true }, grid: { display: false }, border: { color: grid }, title: { display: true, text: c.xName, color: fg } },
        y: { ticks: { color: fg }, grid: { color: grid }, border: { display: false }, title: { display: true, text: c.yName, color: fg } },
      },
    },
  });
}

// ---------- steps ----------
const STEP_ICON = { describe_table: "table", run_sql: "code", make_chart: "chart" };

// One row per tool call. Rows with details (a schema, a query) open on click.
export function renderStep(call, result) {
  const li = el("li", `step${result.isError ? " err" : ""}`);
  const d = el("details");
  const s = el("summary");
  s.innerHTML = icon(STEP_ICON[call.name] || "code");
  const label = el("span", "step-label");
  if (call.name === "describe_table") { label.append("Inspected "); label.append(el("code", "", call.input.table)); }
  else if (call.name === "run_sql") label.append(result.isError ? "Query failed" : `Ran a query${result.artifact?.total !== undefined ? ` · ${result.artifact.total.toLocaleString("en-US")} row${result.artifact.total === 1 ? "" : "s"}` : ""}`);
  else if (call.name === "make_chart") label.append(result.isError ? "Chart failed" : `Drew a ${call.input.type} chart`);
  else label.append(call.name);
  s.append(label);
  s.insertAdjacentHTML("beforeend", icon("chevron", "chev"));
  d.append(s);
  const body = el("div", "step-body");
  if (call.name === "describe_table") body.append(el("pre", "plain", result.content));
  if (call.name === "run_sql") {
    body.append(highlightSql(call.input.sql));
    body.append(result.isError ? el("pre", "plain error", result.content) : resultTable(result.artifact));
  }
  if (call.name === "make_chart") {
    body.append(highlightSql(call.input.sql));
    if (result.isError) body.append(el("pre", "plain error", result.content));
  }
  d.append(body);
  li.append(d);
  return li;
}

export function renderNote(text) {
  const li = el("li", "step note");
  li.append(el("span", "", text));
  return li;
}
