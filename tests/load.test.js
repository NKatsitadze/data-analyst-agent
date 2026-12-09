// Loading files: JSON in its common shapes, and CSV or JSON whose column types change late in the file. Free: no
// model calls, only the in-process DuckDB the eval uses.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../eval/lib/duck.js";
import { openFiles } from "../eval/lib/datasets.js";
import { executeTool } from "../web/agent/tools.js";

const file = (name, text) => ({ name, bytes: new TextEncoder().encode(text) });

// Loads the files, runs fn(ctx), closes the database.
async function withFiles(files, fn) {
  const ctx = await openFiles(files);
  try { return await fn(ctx); } finally { ctx.close(); }
}
const q = async (ctx, sql) => (await ctx.db.query(sql)).rows;
const types = async (ctx, t) => Object.fromEntries(await q(ctx, `SELECT column_name, column_type FROM (DESCRIBE "${t}")`));

test("JSON: an array of objects becomes a table, with types detected", async () => {
  await withFiles([file("Visits 2024.json", '[{"city":"Tbilisi","visits":120,"day":"2024-03-01"},{"city":"Batumi","visits":80,"day":"2024-03-02"}]')], async (ctx) => {
    assert.deepEqual(ctx.tables, ["visits_2024"]);
    assert.deepEqual(await types(ctx, "visits_2024"), { city: "VARCHAR", visits: "BIGINT", day: "DATE" });
    assert.deepEqual(await q(ctx, "SELECT sum(visits)::INTEGER FROM visits_2024"), [[200]]);
  });
});

test("JSON: one object per line (.jsonl and .ndjson); missing keys become NULL", async () => {
  const lines = '{"a":1,"b":"x"}\n{"a":2}\n{"c":true}\n';
  await withFiles([file("l.jsonl", lines), file("n.ndjson", lines)], async (ctx) => {
    for (const t of ctx.tables) assert.deepEqual(await q(ctx, `SELECT a, b, c FROM ${t}`), [[1, "x", null], [2, null, null], [null, null, true]]);
  });
});

test("JSON: a wrapper object {\"data\": [...]} is unwrapped to its records; nested objects can be queried", async () => {
  const bytes = fs.readFileSync(path.join(ROOT, "tests/fixtures/orders.json"));
  await withFiles([{ name: "orders.json", bytes }], async (ctx) => {
    assert.deepEqual(await q(ctx, "SELECT count(*) FROM orders"), [[2]]);
    const t = await types(ctx, "orders");
    assert.deepEqual(Object.keys(t), ["order_id", "customer", "total", "day", "items"]);
    assert.match(t.customer, /^STRUCT/);
    const r = await executeTool("run_sql", { sql: "SELECT customer.city, sum(i.qty) AS qty FROM orders, unnest(items) AS u(i) GROUP BY 1 ORDER BY 1" }, ctx);
    assert.equal(r.isError, false, r.content);
    assert.match(r.content, /Batumi\s*\|\s*4/);
    assert.match(r.content, /Tbilisi\s*\|\s*2/);
    const d = await executeTool("describe_table", { table: "orders" }, ctx);
    assert.match(d.content, /orders: 2 rows/);
  });
});

test("JSON: only a top-level object is unwrapped, and only when it holds exactly one list of records", async () => {
  await withFiles([
    file("one_order.json", '[{"id":1,"items":[{"sku":"A"},{"sku":"B"}]}]'), // an array with one record: kept
    file("two_lists.json", '{"a":[{"x":1}],"b":[{"y":2}]}'), // ambiguous: kept
    file("numbers.json", '{"ids":[1,2,3]}'), // a list of plain values, not records: kept
  ], async (ctx) => {
    for (const t of ctx.tables) assert.deepEqual(await q(ctx, `SELECT count(*) FROM ${t}`), [[1]], t);
  });
});

test("a value that changes type late in the file still loads (CSV as text, JSON as JSON)", async () => {
  const n = 30000; // more rows than DuckDB samples to guess types
  const recs = Array.from({ length: n }, (_, i) => ({ id: i, amount: i === n - 1 ? "n/a" : i * 1.5 }));
  const csv = "id,amount\n" + recs.map((r) => `${r.id},${r.amount}`).join("\n");
  await withFiles([file("late.csv", csv), file("late.json", JSON.stringify(recs))], async (ctx) => {
    assert.equal((await types(ctx, "late")).amount, "VARCHAR");
    assert.equal((await types(ctx, "late_2")).amount, "JSON");
    for (const t of ["late", "late_2"]) {
      assert.deepEqual(await q(ctx, `SELECT count(*), count(TRY_CAST(amount AS DOUBLE)) FROM ${t}`), [[n, n - 1]], t);
    }
  });
});

test("files that load the fast way get the same types as before", async () => {
  await withFiles([file("v.csv", fs.readFileSync(path.join(ROOT, "tests/fixtures/visits.csv"), "utf8"))], async (ctx) => {
    assert.deepEqual(await types(ctx, "v"), { city: "VARCHAR", visits: "BIGINT", day: "DATE" });
  });
});

test("broken JSON fails with DuckDB's message, and nothing stays open", async () => {
  await assert.rejects(openFiles([file("bad.json", '[{"a":1},{"a":')]), /Malformed JSON/);
});

test("after loading JSON, the sandbox still refuses to read files or URLs", async () => {
  await withFiles([file("x.json", '[{"a":1}]')], async (ctx) => {
    for (const sql of ["SELECT * FROM read_json('x.json')", "SELECT * FROM read_json('https://example.com/x.json')", "SELECT * FROM read_json_objects('/etc/hosts')"]) {
      const r = await executeTool("run_sql", { sql }, ctx);
      assert.equal(r.isError, true, sql);
      assert.match(r.content, /Permission Error|not found|does not exist/i, sql);
    }
  });
});
