// Grounding check, in code: every number in the final answer must appear in something the agent actually saw
// (a tool result or the question), allowing for the rounding the answer uses. A number the model typed without a
// query behind it (mental arithmetic, a guess) shows up here as "not found".

const NUM = /(?<![\w.])-?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|percent\b))?(?:\s*(thousand|million|billion|bn|[kmb])\b)?/gi;
const SCALE = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };

// Text that contains digits but isn't a claim about the data: dates and months (2024-12-31, 31/12/2024),
// clock times (6:59) and labels like "3-letter". Blanked out before numbers are read.
const NOT_CLAIMS = [/\b\d{4}-\d{1,2}(?:-\d{1,2})?\b/g, /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, /\b\d{1,2}:\d{2}(?::\d{2})?\b/g, /\b\d+-(?=[a-z])/gi];

function numbersIn(text) {
  const out = [];
  const claims = NOT_CLAIMS.reduce((t, re) => t.replace(re, (s) => " ".repeat(s.length)), String(text));
  for (const m of claims.matchAll(NUM)) {
    const raw = m[0];
    const digits = raw.match(/-?\d[\d,]*(?:\.\d+)?/)[0];
    // "1,234" is a thousands separator; "3,4" (rare) is left as two numbers by treating the comma as a break.
    const clean = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(digits) ? digits.replaceAll(",", "") : digits.split(",")[0];
    const value = Number(clean);
    if (!Number.isFinite(value)) continue;
    const decimals = (clean.split(".")[1] || "").length;
    const scale = SCALE[(m[1] || "").toLowerCase()] || 1;
    // "1.02 million" may be shorthand (1,020,000) or the data's own unit ("12.066 million tonnes" where the column
    // is already in millions), so both readings are tried.
    out.push({ text: raw.trim(), readings: [...new Set([1, scale])].map((s) => ({ value: value * s, step: 10 ** -decimals * s })) });
  }
  return out;
}

// All numbers in the sources, as plain values; date parts ("2024-03-01") count as separate numbers.
function sourceValues(sources) {
  const vals = new Set();
  for (const s of sources) for (const m of String(s).matchAll(/\d+(?:\.\d+)?/g)) vals.add(Number(m[0]));
  return [...vals];
}

// ok: every number in the answer text was found; valueOk: the answer's value itself (the headline result) was.
export function checkAnswer(answer, sources) {
  const all = checkGrounding(`${answer.answer}\n${answer.value}`, sources);
  return { ...all, valueOk: checkGrounding(answer.value, sources).ok };
}

export function checkGrounding(answerText, sources) {
  const vals = sourceValues(sources);
  const numbers = numbersIn(answerText).map((n) => ({
    text: n.text,
    grounded: n.readings.some(({ value, step }) => {
      const target = Math.abs(value);
      const tol = step / 2 + 1e-9 * Math.max(1, target);
      return vals.some((v) => Math.abs(v - target) <= tol);
    }),
  }));
  return { ok: numbers.every((n) => n.grounded), numbers };
}
