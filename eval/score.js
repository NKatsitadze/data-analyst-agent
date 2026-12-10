// Scores one agent answer against the gold answer. Pure code, no LLM: numbers within the rounding the question
// asks for (counts must be exact), text and lists after normalization, dates in any common format, and
// "can't answer" for questions the data can't answer.

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function normText(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/^\s*the\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
}

export function parseNumber(s) {
  const m = String(s ?? "").replace(/(\d),(?=\d{3}\b)/g, "$1").match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/i);
  return m ? Number(m[0]) : null;
}

export function parseDate(s) {
  const t = String(s ?? "").trim().toLowerCase();
  let m = t.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const mon = MONTHS.findIndex((x) => t.includes(x) || t.includes(x.slice(0, 3) + " "));
  m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/); const y = t.match(/\b(\d{4})\b/);
  if (mon >= 0 && m && y) return `${y[1]}-${String(mon + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

const splitList = (s) => String(s ?? "").split(/\s*(?:[,;\n]|\band\b|→|->)\s*/i).map(normText).filter(Boolean);

// Ambiguous questions have more than one reasonable reading (q.readings, q.alt_sql): gold is the most likely
// reading's answer and alts the others' (eval/readings.json). An answer matching any reading is correct;
// reading says which (0 = the most likely one).
export function scoreReadings(q, gold, alts, a) {
  const s = score(q, gold, a);
  if (s.correct || !alts?.length) return { ...s, reading: s.correct && alts?.length ? 0 : null };
  const i = alts.findIndex((g) => score(q, g, a).correct);
  return i >= 0 ? { correct: true, reading: i + 1 } : { ...s, reason: `${s.reason} (or another reading: ${alts.map((g) => JSON.stringify(g)).join(", ")})`, reading: null };
}

// q: the question record; gold: the gold value (number, string, or array); a: the agent's final_answer input.
export function score(q, gold, a) {
  if (!a) return { correct: false, reason: "no final answer" };
  if (!q.answerable) return a.answerable === false ? { correct: true } : { correct: false, reason: "answered an unanswerable question" };
  if (a.answerable === false) return { correct: false, reason: "said it can't be answered" };
  const v = a.value;
  switch (q.answer_type) {
    case "number": {
      const n = parseNumber(v);
      if (n === null) return { correct: false, reason: `no number in value "${v}"` };
      const tol = q.decimals != null ? 0.51 * 10 ** -q.decimals : 0.005 * Math.abs(gold);
      const ok = Math.abs(n - gold) <= Math.max(tol, 1e-9 * Math.abs(gold));
      return ok ? { correct: true } : { correct: false, reason: `got ${n}, expected ${gold}` };
    }
    case "text": {
      const ok = [gold, ...(q.aliases || [])].some((g) => normText(g) === normText(v));
      return ok ? { correct: true } : { correct: false, reason: `got "${v}", expected "${gold}"` };
    }
    case "date": {
      const d = parseDate(v);
      return d === gold ? { correct: true } : { correct: false, reason: `got "${v}" (${d}), expected ${gold}` };
    }
    case "list": {
      const got = splitList(v), want = gold.map(normText);
      const ok = q.ordered ? got.length === want.length && got.every((x, i) => x === want[i])
        : got.length === want.length && want.every((x) => got.includes(x));
      return ok ? { correct: true } : { correct: false, reason: `got [${got.join(" | ")}], expected [${want.join(" | ")}]` };
    }
    default: return { correct: false, reason: `unknown answer type ${q.answer_type}` };
  }
}
