// Runs the real agent (Claude Haiku 5.5, same request as the website) on eval questions and scores the answers.
// COSTS MONEY: it refuses to call the API without --yes. Get Nika's OK and a cost estimate first (CLAUDE.md).
//
//   node eval/run.js --split dev                 # prints the plan and cost estimate, calls nothing
//   node eval/run.js --split dev --yes           # runs; results in eval/runs/<time>-dev/
//   node eval/run.js --resume eval/runs/<dir> --yes   # finishes an interrupted run (skips scored questions)
//   options: --ids o01,s04  --effort low|medium  --concurrency 4  --label note
//
// Needs DATA_AGENT_ANTHROPIC_API_KEY (environment or the git-ignored .env). A global ANTHROPIC_API_KEY is
// deliberately ignored, so another account is never billed by accident.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { ROOT } from "./lib/duck.js";
import { openWorkerDb } from "./lib/duck_pool.js";
import { scoreReadings } from "./score.js";
import { runAgent } from "../web/agent/agent.js";
import { PROMPT_VERSION } from "../web/agent/prompt.js";
import { buildRequest, costOf, EFFORT, MODEL } from "../web/agent/request.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));

const questions = fs.readFileSync(path.join(ROOT, "eval/questions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const gold = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/gold.json"), "utf8"));
const readingsPath = path.join(ROOT, "eval/readings.json");
const readings = fs.existsSync(readingsPath) ? JSON.parse(fs.readFileSync(readingsPath, "utf8")) : {}; // other readings of ambiguous questions

let dir, config;
if (args.resume) {
  dir = path.resolve(args.resume);
  config = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
} else {
  const split = args.split || "dev";
  const ids = args.ids ? String(args.ids).split(",") : null;
  config = {
    split, ids, model: MODEL, effort: args.effort || EFFORT, prompt: PROMPT_VERSION, label: args.label || "",
    questions: questions.filter((q) => (ids ? ids.includes(q.id) : q.split === split)).map((q) => q.id),
  };
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  dir = path.join(ROOT, "eval/runs", `${stamp}-${ids ? "ids" : split}${config.label ? "-" + config.label : ""}`);
}
const todo = questions.filter((q) => config.questions.includes(q.id));
const resultsFile = path.join(dir, "results.jsonl");
const done = new Set(fs.existsSync(resultsFile)
  ? fs.readFileSync(resultsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.status !== "error").map((r) => r.id)
  : []);
const pending = todo.filter((q) => !done.has(q.id));

// Estimate from the design: ~5 calls per question, ~25k input tokens (most from cache after step 1), ~3k output.
const est = pending.length * costOf({ input_tokens: 8000, cache_read_input_tokens: 20000, cache_creation_input_tokens: 6000, output_tokens: 3000 });
console.log(`${pending.length} question(s) to run (${config.split}${config.ids ? ", ids" : ""}), model ${config.model}, effort ${config.effort}, prompt ${config.prompt}`);
console.log(`Estimated cost: about $${est.toFixed(2)} (rough; the run prints the real cost)`);
if (!args.yes) { console.log("Not running: add --yes once this run is approved."); process.exit(0); }

function apiKey() {
  if (process.env.DATA_AGENT_ANTHROPIC_API_KEY) return process.env.DATA_AGENT_ANTHROPIC_API_KEY;
  const envFile = path.join(ROOT, ".env");
  if (fs.existsSync(envFile)) {
    const m = fs.readFileSync(envFile, "utf8").match(/^\s*DATA_AGENT_ANTHROPIC_API_KEY\s*=\s*"?([^"\n]+)"?\s*$/m);
    if (m) return m[1].trim();
  }
  console.error("DATA_AGENT_ANTHROPIC_API_KEY is not set (environment or .env). Not running.");
  process.exit(1);
}
const client = new Anthropic({ apiKey: apiKey(), timeout: 120_000, maxRetries: 2 });
const callModel = async (messages) => {
  const m = await client.messages.create(buildRequest(messages, { effort: config.effort }));
  return { content: m.content, stop_reason: m.stop_reason, usage: m.usage };
};

fs.mkdirSync(path.join(dir, "traces"), { recursive: true });
fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(config, null, 1) + "\n");

const dbs = {};
const dbFor = async (ds) => (dbs[ds] ??= openWorkerDb(ds));
let next = 0, finished = 0;
async function worker() {
  while (next < pending.length) {
    const q = pending[next++];
    const { db, tables } = await dbFor(q.dataset);
    const t0 = Date.now();
    const r = await runAgent({ question: q.question, tables, db, callModel, history: (q.context || []).map((c) => ({ ...c, checked: true })) }); // context turns are verified by make_gold.js
    const s = r.status === "answered" ? scoreReadings(q, gold[q.id], readings[q.id]?.map((x) => x.value), r.answer) : { correct: false, reason: r.status };
    const row = {
      id: q.id, dataset: q.dataset, kind: q.kind, status: r.status, correct: s.correct, reason: s.reason || "",
      value: r.answer?.value ?? null, answerable: r.answer?.answerable ?? null, answer: r.answer?.answer ?? null,
      ...(q.readings ? { reading: s.reading ?? null } : {}), follow_up: r.answer?.follow_up ?? null, follow_up_dropped: r.followUpDropped ?? null,
      grounded: r.grounding ? r.grounding.ok : null, value_grounded: r.grounding ? r.grounding.valueOk : null, ungrounded: r.grounding?.numbers.filter((n) => !n.grounded).map((n) => n.text) ?? [],
      steps: r.steps, tool_calls: r.log.length, tool_errors: r.log.filter((l) => l.isError).length,
      usage: r.usage, cost: r.cost, seconds: Math.round((Date.now() - t0) / 100) / 10, error: r.error,
    };
    fs.writeFileSync(path.join(dir, "traces", `${q.id}.json`), JSON.stringify({ question: q.question, context: q.context, head: r.head, gold: gold[q.id] ?? null, result: row, messages: r.messages, log: r.log.map(({ artifact, ...l }) => l) }, null, 1));
    fs.appendFileSync(resultsFile, JSON.stringify(row) + "\n");
    finished++;
    console.log(`${String(finished).padStart(3)}/${pending.length} ${q.id} ${row.correct ? "✓" : "✗"} ${row.status} steps ${row.steps} $${row.cost.toFixed(4)} ${row.reason}`);
  }
}
await Promise.all(Array.from({ length: Number(args.concurrency) || 3 }, worker));
for (const p of Object.values(dbs)) (await p).close();

// Summary over all scored questions of this run (including earlier resumed ones).
const rows = fs.readFileSync(resultsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const latest = Object.values(Object.fromEntries(rows.map((r) => [r.id, r]))).filter((r) => config.questions.includes(r.id));
const failures = latest.filter((r) => r.status === "error");
const scored = latest.filter((r) => r.status !== "error");
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
const by = (key) => Object.entries(scored.reduce((m, r) => ((m[r[key]] ??= []).push(r), m), {}))
  .map(([k, rs]) => `${k} ${rs.filter((r) => r.correct).length}/${rs.length}`).join(", ");
const usage = scored.reduce((u, r) => { for (const [k, v] of Object.entries(r.usage)) u[k] = (u[k] || 0) + v; return u; }, {});
const cost = scored.reduce((a, r) => a + r.cost, 0);
const answeredRows = scored.filter((r) => r.grounded !== null);
const summary = {
  run: path.basename(dir), ...config, questions: config.questions.length, scored: scored.length, failures: failures.length,
  correct: scored.filter((r) => r.correct).length, accuracy: pct(scored.filter((r) => r.correct).length, scored.length),
  by_dataset: by("dataset"), by_kind: by("kind"),
  statuses: scored.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {}),
  avg_steps: +(scored.reduce((a, r) => a + r.steps, 0) / (scored.length || 1)).toFixed(2),
  avg_tool_errors: +(scored.reduce((a, r) => a + r.tool_errors, 0) / (scored.length || 1)).toFixed(2),
  grounded: pct(answeredRows.filter((r) => r.grounded).length, answeredRows.length),
  value_grounded: pct(answeredRows.filter((r) => r.value_grounded).length, answeredRows.length),
  usage, cache_read_share: pct(usage.cache_read_input_tokens || 0, (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0)),
  // Ambiguous questions: which reading the agent answered (0 = the most likely one) and how often it offered another.
  ...(scored.some((r) => "reading" in r) ? {
    readings: scored.filter((r) => "reading" in r).reduce((m, r) => ((m[r.reading ?? "none"] = (m[r.reading ?? "none"] || 0) + 1), m), {}),
    offered: pct(scored.filter((r) => "reading" in r && r.follow_up).length, scored.filter((r) => "reading" in r).length),
  } : {}),
  cost_total: +cost.toFixed(4), cost_per_question: +(cost / (scored.length || 1)).toFixed(5),
  avg_seconds: +(scored.reduce((a, r) => a + r.seconds, 0) / (scored.length || 1)).toFixed(1),
};
fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(summary, null, 1) + "\n");
console.log("\n" + JSON.stringify(summary, null, 1));
if (failures.length) console.log(`\n${failures.length} question(s) failed with an API error and are NOT scored; finish with --resume ${path.relative(ROOT, dir)} --yes`);
