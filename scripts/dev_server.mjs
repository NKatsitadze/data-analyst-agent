// Local server for the website: serves web/ and the /api/step function.
//   node scripts/dev_server.mjs --mock   # free: a scripted fake model (for UI tests); no API key needed
//   node scripts/dev_server.mjs          # real model through web/api/step.js: COSTS MONEY, needs Nika's OK
// The mock still checks every conversation with the proxy's validator, so the page is tested against it too.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../eval/lib/duck.js";
import { validateMessages } from "../web/api/_validate.js";

const MOCK = process.argv.includes("--mock");
const PORT = Number(process.env.PORT || 8787);
const WEB = path.join(ROOT, "web");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".csv": "text/csv", ".md": "text/plain", ".parquet": "application/octet-stream", ".json": "application/json" };

let n = 0;
const use = (name, input) => ({ type: "tool_use", id: `toolu_mock${++n}`, name, input });
// A scripted model that uses real tools on whatever tables are loaded. Question keywords pick a scenario:
// "unanswerable", "ungrounded", "loop" (runs out of steps), "refuse", "sandbox" (forbidden queries first), "no numbers",
// "suggest" (answers with a follow-up suggestion); anything else gets a normal 3-step answer. Only the new question
// counts, not the earlier turns a follow-up carries.
function mockReply(messages) {
  const first = messages[0].content;
  const q = (first.match(/\nNew question: ([\s\S]*?)\n\nLoaded tables:/) || [])[1] ?? first.split("\n\nLoaded tables:")[0];
  const table = first.match(/Loaded tables: ([^,\n]+)/)[1].trim();
  const k = messages.filter((m) => m.role === "assistant").length;
  const usage = { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: k * 1500, cache_creation_input_tokens: 400 };
  const r = (content) => ({ content: [{ type: "thinking", thinking: "", signature: "mock" }, ...content], stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage });
  if (/refuse/i.test(q)) return { content: [], stop_reason: "refusal", usage };
  if (/loop/i.test(q)) return r([use("run_sql", { sql: `SELECT count(*) AS n FROM ${table}` })]);
  if (/sandbox/i.test(q) && k === 0) return r([
    use("run_sql", { sql: "SELECT * FROM read_csv('https://example.com/x.csv')" }),
    use("run_sql", { sql: `DROP TABLE ${table}` }),
    use("run_sql", { sql: "SET enable_external_access = true" }),
  ]);
  if (/full scan/i.test(q) && k === 0) return r([use("run_sql", { sql: `SELECT hour(tpep_pickup_datetime) AS h, avg(fare_amount) AS avg_fare, count(*) AS n FROM ${table} GROUP BY 1 ORDER BY 1` })]);
  if (/full scan/i.test(q)) return r([use("final_answer", { answer: "Done.", value: "", answerable: true, evidence_sql: [] })]);
  if (k === 0) return r([{ type: "text", text: "Let me look at the table first." }, use("describe_table", { table })]);
  if (k === 1) return r([
    use("run_sql", { sql: `SELECT no_such_column FROM ${table}` }),
    use("run_sql", { sql: `SELECT count(*) AS n FROM ${table}` }),
    use("make_chart", { type: "bar", title: "Rows in the table", sql: `SELECT '${table}' AS t, count(*) AS n FROM ${table}` }),
  ]);
  const last = JSON.stringify(messages.at(-1).content);
  const rows = (last.match(/n\\n(\d+)\\n/) || [])[1] || "0";
  if (/no numbers/i.test(q)) return r([use("final_answer", { answer: "The busiest city is Tbilisi.", value: "Tbilisi", answerable: true, evidence_sql: [] })]);
  if (/unanswerable/i.test(q)) return r([use("final_answer", { answer: "The tables don't contain that information.", value: "", answerable: false, evidence_sql: [] })]);
  const num = /ungrounded/i.test(q) ? "12345" : rows;
  const follow_up = /suggest/i.test(q) ? "Should I split that by status?" : "";
  return r([use("final_answer", { answer: `The table ${table} has ${num} rows.`, value: num, answerable: true, evidence_sql: [`SELECT count(*) AS n FROM ${table}`], follow_up })]);
}

// The same security headers as production (web/vercel.json), so local tests catch anything they break.
const HEADERS = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, "web/vercel.json"), "utf8")).headers[0].headers.map((h) => [h.key, h.value]));

const realHandler = MOCK ? null : (await import("../web/api/step.js")).default;

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === "/api/step") {
    let raw = ""; for await (const c of req) raw += c;
    let body; try { body = JSON.parse(raw); } catch { body = {}; }
    const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (MOCK) {
      const problem = validateMessages(body.messages);
      if (problem) { console.log("REJECTED:", problem); return send(400, { error: problem }); }
      await new Promise((r) => setTimeout(r, 150));
      return send(200, mockReply(body.messages));
    }
    const shim = { headers: {}, statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(o) { send(this.statusCode, o); } };
    return realHandler({ method: req.method, headers: req.headers, body, socket: req.socket }, shim);
  }
  const file = path.join(WEB, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
  if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory() || file.includes(`${path.sep}api${path.sep}`)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { ...HEADERS, "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`http://localhost:${PORT} (${MOCK ? "mock model, free" : "REAL model, costs money"})`));
