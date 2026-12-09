// Builds review/questions.html: one card per eval question with its gold answer and reference SQL, and
// OK / Problem buttons that save to the artifact's database (collection "qreview"). Run after make_gold.js.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../eval/lib/duck.js";

const qs = fs.readFileSync(path.join(ROOT, "eval/questions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const gold = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/gold.json"), "utf8"));
const shown = (q) => {
  if (!q.answerable) return "Can't be answered from this data";
  const g = gold[q.id];
  if (q.answer_type === "list") return g.join(", ");
  if (q.answer_type === "number") {
    const r = Number(g).toLocaleString("en-US", { maximumFractionDigits: q.decimals ?? 3, minimumFractionDigits: q.decimals ?? 0 });
    return Number.isInteger(g) || String(g).split(".")[1]?.length <= (q.decimals ?? 0) ? r : `${r}  (exact ${g})`;
  }
  return String(g);
};
const data = qs.map((q) => ({ id: q.id, split: q.split, ds: q.dataset, kind: q.kind.replace("_", " "), q: q.question,
  a: shown(q), aliases: q.aliases || [], sql: q.ref_sql || "", sql2: q.ref_sql2 || "" }));
const tpl = fs.readFileSync(path.join(ROOT, "scripts/review_template.html"), "utf8");
fs.writeFileSync(path.join(ROOT, "review/questions.html"), tpl.replace("/*DATA*/[]", JSON.stringify(data).replaceAll("<", "\\u003c")));
console.log("review/questions.html:", data.length, "questions");
