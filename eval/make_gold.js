// Computes the gold answer of every answerable question from its reference SQL, on the same DuckDB the agent uses.
// Where a question has a second, independent reference SQL (messy-data questions), both must agree.
// Writes eval/gold.json. Free: no API calls.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./lib/duck.js";
import { openDataset } from "./lib/datasets.js";
import { parseNumber, score } from "./score.js";

const questions = fs.readFileSync(path.join(ROOT, "eval/questions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const open = {};
const gold = {};
const naive = {}; // the naive (trap-falling) answer of each hard question, for the review page
const readings = {}; // ambiguous questions: the answer of each other reasonable reading
let problems = 0;

async function answerOf(q, sql) {
  open[q.dataset] ??= await openDataset(q.dataset);
  const { rows } = await open[q.dataset].db.query(sql);
  if (rows.some((r) => r.length !== 1)) throw new Error("reference SQL must return one column");
  if (q.answer_type === "list") return rows.map((r) => String(r[0]));
  if (rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}`);
  const v = rows[0][0];
  if (v === null) throw new Error("reference answer is NULL");
  return q.answer_type === "number" ? Number(v) : String(v);
}

// Feed a gold value back through the scorer as if it were an agent's answer.
const asAnswer = (q, v) => ({ answerable: true, value: Array.isArray(v) ? v.join(", ") : String(v) });

// Follow-up questions come after scripted earlier turns. Each turn must be true: its SQL gives its value (at the
// precision the value is written with), and its answer text states that value, so a wrong follow-up answer is
// never caused by a wrong earlier turn.
async function checkContext(q) {
  for (const [i, c] of (q.context || []).entries()) {
    const type = c.type || "number";
    const decimals = (String(c.value).split(".")[1] || "").length;
    const cq = { dataset: q.dataset, answerable: true, answer_type: type, decimals, ordered: true };
    const got = await answerOf(cq, c.sql).catch((e) => { throw new Error(`context ${i + 1} SQL failed: ${e.message.split("\n")[0]}`); });
    const s = score(cq, type === "list" ? String(c.value).split(/\s*,\s*/) : type === "number" ? parseNumber(c.value) : c.value, asAnswer(cq, got));
    if (!s.correct) throw new Error(`context ${i + 1} is wrong: ${s.reason}`);
    const parts = type === "list" ? String(c.value).split(/\s*,\s*/) : [String(c.value)];
    const missing = parts.filter((p) => !c.answer.toLowerCase().includes(p.toLowerCase()));
    if (missing.length) throw new Error(`context ${i + 1} answer doesn't state ${missing.join(", ")}`);
  }
  return q.context?.length ? ` context ok (${q.context.length})` : "";
}

for (const q of questions) {
  if (!q.answerable) {
    if (!q.context) continue;
    try { console.log(q.id.padEnd(4), q.split.padEnd(5), "(unanswerable)", await checkContext(q)); }
    catch (e) { problems++; console.log(q.id.padEnd(4), "PROBLEM:", e.message.split("\n")[0]); }
    continue;
  }
  try {
    gold[q.id] = await answerOf(q, q.ref_sql);
    if (!score(q, gold[q.id], asAnswer(q, gold[q.id])).correct) throw new Error("gold does not pass its own scorer");
    if (q.ref_sql2) {
      const second = await answerOf(q, q.ref_sql2);
      const s = score(q, gold[q.id], asAnswer(q, second));
      if (!s.correct) throw new Error(`second SQL disagrees: ${s.reason}`);
    }
    // Hard questions also carry naive_sql: the query someone would write if they fell into the question's trap.
    // It must run and score as wrong, or the question isn't actually hard.
    let note = (q.ref_sql2 ? "(2 SQL agree)" : "") + await checkContext(q);
    // Ambiguous questions: every other reading must give a different answer from the main one and from each other,
    // or the question isn't ambiguous in a way that matters.
    if (q.alt_sql) {
      if (q.readings?.length !== q.alt_sql.length + 1) throw new Error("readings needs one label per reading (main first)");
      const vals = [gold[q.id]];
      for (const sql of q.alt_sql) {
        const v = await answerOf(q, sql).catch((e) => { throw new Error(`alt SQL failed: ${e.message.split("\n")[0]}`); });
        if (vals.some((g) => score(q, g, asAnswer(q, v)).correct)) throw new Error(`another reading gives the same answer: ${JSON.stringify(v)}`);
        vals.push(v);
      }
      readings[q.id] = vals.slice(1).map((value, i) => ({ label: q.readings[i + 1], value }));
      note += ` other readings: ${vals.slice(1).map((v) => JSON.stringify(v)).join(", ")}`;
    }
    if (q.naive_sql) {
      const n = await answerOf(q, q.naive_sql).catch((e) => { throw new Error(`naive SQL failed: ${e.message.split("\n")[0]}`); });
      if (score(q, gold[q.id], asAnswer(q, n)).correct) throw new Error(`naive SQL also scores as correct: ${JSON.stringify(n)}`);
      naive[q.id] = n;
      note += ` naive wrong: ${JSON.stringify(n)}`;
    }
    console.log(q.id.padEnd(4), q.split.padEnd(5), JSON.stringify(gold[q.id]), note);
  } catch (e) {
    problems++;
    console.log(q.id.padEnd(4), "PROBLEM:", e.message.split("\n")[0]);
  }
}
for (const o of Object.values(open)) o.close();
fs.writeFileSync(path.join(ROOT, "eval/gold.json"), JSON.stringify(gold, null, 1) + "\n");
fs.writeFileSync(path.join(ROOT, "eval/readings.json"), JSON.stringify(readings, null, 1) + "\n");
if (Object.keys(naive).length) fs.writeFileSync(path.join(ROOT, "eval/naive.json"), JSON.stringify(naive, null, 1) + "\n");
console.log(`\n${Object.keys(gold).length} gold answers, ${problems} problems`);
process.exit(problems ? 1 : 0);
