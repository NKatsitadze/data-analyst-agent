// The eval scorer and small helpers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { score, parseDate, parseNumber } from "../eval/score.js";
import { tableName } from "../web/agent/sql.js";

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
