// Re-scores a saved run from its traces, with the current scorer and grounding check. Free: no API calls.
// Use it after fixing score.js or verify.js, instead of paying for a new run.
//   node eval/regrade.js eval/runs/<dir>
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./lib/duck.js";
import { scoreReadings } from "./score.js";
import { checkAnswer } from "../web/agent/verify.js";

const dir = path.resolve(process.argv[2] || "");
const questions = Object.fromEntries(fs.readFileSync(path.join(ROOT, "eval/questions.jsonl"), "utf8").trim().split("\n").map((l) => { const q = JSON.parse(l); return [q.id, q]; }));
const gold = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/gold.json"), "utf8"));
const readingsPath = path.join(ROOT, "eval/readings.json");
const readings = fs.existsSync(readingsPath) ? JSON.parse(fs.readFileSync(readingsPath, "utf8")) : {}; // other readings of ambiguous questions
const rows = fs.readFileSync(path.join(dir, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
let changed = 0;
const out = rows.map((r) => {
  const tracePath = path.join(dir, "traces", `${r.id}.json`);
  if (r.status !== "answered" || !fs.existsSync(tracePath)) return r;
  const t = JSON.parse(fs.readFileSync(tracePath, "utf8"));
  // head: the question without earlier turns; plus the scripted earlier answers, which make_gold.js verifies.
  const sources = [t.head ?? t.messages[0].content, ...(questions[r.id]?.context || []).map((c) => c.answer), ...t.log.map((l) => l.content)];
  const a = { answer: r.answer, value: r.value, answerable: r.answerable };
  const s = scoreReadings(questions[r.id], gold[r.id], readings[r.id]?.map((x) => x.value), a);
  const g = r.answerable ? checkAnswer(a, sources) : null;
  const next = { ...r, ...(questions[r.id]?.readings ? { reading: s.reading ?? null } : {}), correct: s.correct, reason: s.reason || "", grounded: g ? g.ok : null, value_grounded: g ? g.valueOk : null, ungrounded: g ? g.numbers.filter((n) => !n.grounded).map((n) => n.text) : [] };
  if (next.correct !== r.correct || next.grounded !== r.grounded) { changed++; console.log(`${r.id}: correct ${r.correct}→${next.correct}, grounded ${r.grounded}→${next.grounded} ${next.ungrounded.join(", ")}`); }
  return next;
});
fs.writeFileSync(path.join(dir, "results.jsonl"), out.map((r) => JSON.stringify(r)).join("\n") + "\n");
const answered = out.filter((r) => r.grounded !== null);
const summaryPath = path.join(dir, "summary.json");
const summary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
summary.correct = out.filter((r) => r.correct).length;
summary.accuracy = `${((100 * summary.correct) / out.length).toFixed(1)}%`;
summary.grounded = `${((100 * answered.filter((r) => r.grounded).length) / (answered.length || 1)).toFixed(1)}%`;
summary.value_grounded = `${((100 * answered.filter((r) => r.value_grounded).length) / (answered.length || 1)).toFixed(1)}%`;
summary.regraded = new Date().toISOString().slice(0, 10);
fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 1) + "\n");
console.log(`${changed} changed · accuracy ${summary.accuracy} · grounded ${summary.grounded}`);
