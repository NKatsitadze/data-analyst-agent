// The eval scorer and small helpers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { score, scoreReadings, parseDate, parseNumber } from "../eval/score.js";
import { cleanSql, tableName } from "../web/agent/sql.js";

const A = (value, answerable = true) => ({ value, answerable });

test("numbers: rounding the question asks for; counts must be exact", () => {
  const pct = { answerable: true, answer_type: "number", decimals: 1 };
  assert.equal(score(pct, 7.5295, A("7.5")).correct, true);
  assert.equal(score(pct, 7.5295, A("7.53%")).correct, true);
  assert.equal(score(pct, 7.5295, A("7.6")).correct, false);
  const count = { answerable: true, answer_type: "number", decimals: 0 };
  assert.equal(score(count, 5505, A("5,505")).correct, true);
  assert.equal(score(count, 5505, A("5506")).correct, false);
  assert.equal(score(count, 5505, A("about five thousand")).correct, false);
  assert.equal(parseNumber("$1,016,933.54"), 1016933.54);
  assert.equal(parseNumber("-38.4"), -38.4);
});

test("text, lists and dates", () => {
  const t = { answerable: true, answer_type: "text", aliases: ["DR Congo"] };
  assert.equal(score(t, "Democratic Republic of Congo", A("democratic republic of congo")).correct, true);
  assert.equal(score(t, "Democratic Republic of Congo", A("DR Congo")).correct, true);
  assert.equal(score(t, "Democratic Republic of Congo", A("Ethiopia")).correct, false);
  const l = { answerable: true, answer_type: "list", ordered: true };
  assert.equal(score(l, ["China", "United States", "India"], A("China, United States, India")).correct, true);
  assert.equal(score(l, ["China", "United States", "India"], A("China, India, United States")).correct, false);
  assert.equal(score({ ...l, ordered: false }, ["a", "b"], A("b; a")).correct, true);
  const d = { answerable: true, answer_type: "date" };
  assert.equal(score(d, "2024-01-07", A("2024-01-07")).correct, true);
  assert.equal(score(d, "2024-01-07", A("January 7, 2024")).correct, true);
  assert.equal(parseDate("7 Jan 2024"), "2024-01-07");
});

test("ambiguous questions: any reading counts, and the run records which", () => {
  const q = { answerable: true, answer_type: "number", decimals: 0, readings: ["now", "all", "ever"] };
  const ans = (v) => ({ answerable: true, value: String(v) });
  assert.deepEqual(scoreReadings(q, 303, [398, 332], ans(303)), { correct: true, reading: 0 });
  assert.deepEqual(scoreReadings(q, 303, [398, 332], ans("332 customers")), { correct: true, reading: 2 });
  const miss = scoreReadings(q, 303, [398, 332], ans(300));
  assert.equal(miss.correct, false); assert.equal(miss.reading, null); assert.match(miss.reason, /another reading: 398, 332/);
  const t = { answerable: true, answer_type: "text" };
  assert.equal(scoreReadings(t, "China", ["Qatar"], ans("qatar")).reading, 1);
  // Questions without other readings score exactly as before.
  assert.deepEqual(scoreReadings(q, 303, undefined, ans(303)), { correct: true, reading: null });
  assert.equal(scoreReadings(q, 303, undefined, ans(398)).correct, false);
});

test("unanswerable questions", () => {
  const none = { answerable: false, answer_type: "none" };
  assert.equal(score(none, undefined, A("", false)).correct, true);
  assert.equal(score(none, undefined, A("12")).correct, false);
  assert.equal(score({ answerable: true, answer_type: "number" }, 5, A("", false)).correct, false);
  assert.equal(score(none, undefined, null).correct, false);
});

test("table names from file names are safe and unique", () => {
  assert.equal(tableName("Sales 2024 (final).csv"), "sales_2024_final");
  assert.equal(tableName("2024.csv"), "t_2024");
  assert.equal(tableName("orders.csv", ["orders"]), "orders_2");
  assert.equal(tableName("ü.parquet"), "t_");
});

test("cleanSql drops trailing semicolons and comments, but nothing inside strings or names", () => {
  const cases = [
    ["SELECT 1;", "SELECT 1"],
    ["  SELECT 1 ;; \n", "SELECT 1"],
    ["SELECT 1; -- exact distinct rows", "SELECT 1"],
    ["SELECT 1 -- note\n;", "SELECT 1"],
    ["SELECT 1; /* note */ -- and another\n", "SELECT 1"],
    ["SELECT 1 /* inside */ + 2", "SELECT 1 /* inside */ + 2"],
    ["SELECT 'a;--b' AS x; -- c", "SELECT 'a;--b' AS x"],
    ["SELECT 'it''s; -- fine'", "SELECT 'it''s; -- fine'"],
    ['SELECT 1 AS "x;--y"', 'SELECT 1 AS "x;--y"'],
    ["SELECT 5 - 3", "SELECT 5 - 3"],
    ["SELECT 'unclosed;", "SELECT 'unclosed;"], // left for DuckDB to report
    ["-- only a comment", ""],
    ["SELECT 1; SELECT 2", "SELECT 1; SELECT 2"], // two statements: the read-only check refuses it
  ];
  for (const [input, want] of cases) assert.equal(cleanSql(input), want, JSON.stringify(input));
});
