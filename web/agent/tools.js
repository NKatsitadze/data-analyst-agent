// The agent's tools: their definitions (sent to the model) and what runs when the model calls one. Tools only
// read: the data can't be changed, and nothing can leave the page (see sandboxSql in sql.js).
import { checkReadOnly, cleanSql, formatTable, quoteIdent, runForModel } from "./sql.js";

const MAX_RESULT = 10000; // characters of any tool result (the proxy refuses longer ones)
const MAX_CHART_POINTS = 500;
export const CHART_TYPES = ["bar", "line", "pie", "scatter"];

const tool = (name, description, properties) => ({
  name, description, strict: true,
  input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
});

export const TOOLS = [
  tool("describe_table",
    "Shows a table's columns and types, its number of rows, how many values are missing in each column, and 5 sample rows. Use it before querying a table.",
    { table: { type: "string", description: "The table name, as listed in the user's message." } }),
  tool("run_sql",
    "Runs one read-only DuckDB query (SELECT, or WITH ... SELECT) and returns the result as text: at most 50 rows, with the total number of rows when there are more. Aggregate in SQL rather than reading many rows. Errors come back as text so you can fix the query.",
    { sql: { type: "string", description: "One DuckDB SQL query." } }),
  tool("make_chart",
    "Draws a chart for the user. The SQL must return exactly two columns: the label or x value first, the number second, at most 500 rows, in the order to draw them.",
    {
      type: { type: "string", enum: CHART_TYPES, description: "bar to compare groups, line for a trend over time, pie for shares of a whole, scatter for two numbers." },
      sql: { type: "string", description: "One DuckDB SQL query returning two columns: label (or x), then value." },
      title: { type: "string", description: "A short chart title that says what is shown, with units." },
    }),
  tool("final_answer",
    "Gives the user your final answer. Call it exactly once, at the end, and only after your queries have produced the result.",
    {
      answer: { type: "string", description: "The answer for the user in plain language: the result first, then one short sentence on how you handled anything messy in the data that affected it." },
      value: { type: "string", description: "Only the answer value, for automatic checking: a number without units, currency signs or thousands separators (for example 1234.5); or a name; or a date as YYYY-MM-DD; or a comma-separated list in the order asked. An empty string if answerable is false." },
      answerable: { type: "boolean", description: "false if the tables don't contain what the question needs." },
      evidence_sql: { type: "array", items: { type: "string" }, description: "The SQL queries whose results the answer comes from." },
      follow_up: { type: "string", description: "Usually an empty string. Fill it only when the question could also be read another way that changes the result, or when there is one obvious next step. Then write one short question offering it to the user, which they can accept with \"yes\" (for example \"Should I include refunded orders too?\" or \"Should I split this by month?\"). Under 200 characters. Don't state results in it; any number in it must come from your query results." },
    }),
];
export const TOOL_NAMES = TOOLS.map((t) => t.name);

const errorText = (e) => {
  const lines = String(e?.message ?? e).split("\n").map((l) => l.trimEnd()).filter(Boolean);
  return lines.slice(0, 6).join("\n").slice(0, 1500);
};
const capped = (s) => (s.length > MAX_RESULT ? s.slice(0, MAX_RESULT) + "\n(output cut)" : s);

// Runs one tool call. ctx = {db, tables}. Returns {content, isError, artifact}: content is what the model sees;
// artifact is for the page (result rows, chart data) and never goes to the model.
export async function executeTool(name, input, ctx) {
  try {
    if (name === "describe_table") return await describeTable(String(input?.table ?? ""), ctx);
    if (name === "run_sql") return await runSql(String(input?.sql ?? ""), ctx);
    if (name === "make_chart") return await makeChart(input ?? {}, ctx);
    return { content: `Unknown tool "${name}".`, isError: true };
  } catch (e) {
    return { content: `Error: ${errorText(e)}`, isError: true };
  }
}

async function describeTable(table, { db, tables }) {
  const name = tables.find((t) => t === table) ?? tables.find((t) => t.toLowerCase() === table.toLowerCase());
  if (!name) return { content: `No table "${table}". Tables: ${tables.join(", ")}.`, isError: true };
  const t = quoteIdent(name);
  const cols = (await db.query(`SELECT column_name, column_type FROM (DESCRIBE ${t})`)).rows;
  const n = Number((await db.query(`SELECT count(*) FROM ${t}`)).rows[0][0]);
  const missing = (await db.query(`SELECT count(*) - count(COLUMNS(*)) FROM ${t}`)).rows[0];
  const sample = await runForModel(db, `SELECT * FROM ${t} LIMIT 5`);
  const lines = cols.map(([c, type], i) => `- ${c} ${type}${Number(missing[i]) ? ` (${missing[i]} missing)` : ""}`);
  const content = `Table ${name}: ${n} rows, ${cols.length} columns\n${lines.join("\n")}\nSample rows:\n${sample.text}`;
  return { content: capped(content), isError: false, artifact: { table: name } };
}

async function runSql(sql, { db }) {
  const problem = await checkReadOnly(db, sql);
  if (problem) return { content: problem, isError: true };
  const r = await runForModel(db, sql);
  return { content: capped(r.text), isError: false, artifact: { sql: cleanSql(sql), columns: r.columns, rows: r.rows, total: r.total } };
}

async function makeChart({ type, sql, title }, { db }) {
  if (!CHART_TYPES.includes(type)) return { content: `Chart type must be one of: ${CHART_TYPES.join(", ")}.`, isError: true };
  const problem = await checkReadOnly(db, sql);
  if (problem) return { content: problem, isError: true };
  const r = await db.query(`SELECT COLUMNS(*)::VARCHAR FROM (\n${cleanSql(sql)}\n) LIMIT ${MAX_CHART_POINTS + 1}`);
  if (r.columns.length !== 2) return { content: `The chart query must return exactly 2 columns; it returned ${r.columns.length}.`, isError: true };
  if (r.rows.length > MAX_CHART_POINTS) return { content: `Too many points (over ${MAX_CHART_POINTS}). Aggregate or filter first.`, isError: true };
  if (!r.rows.length) return { content: "The chart query returned no rows.", isError: true };
  const values = r.rows.map((row) => (row[1] === null ? null : Number(row[1])));
  if (values.some((v) => v !== null && !Number.isFinite(v))) return { content: "The second column must be numeric.", isError: true };
  const labels = r.rows.map((row) => (row[0] === null ? "(missing)" : String(row[0])));
  if (type === "scatter" && labels.some((x) => !Number.isFinite(Number(x)))) return { content: "For a scatter chart both columns must be numeric.", isError: true };
  const preview = formatTable(r.columns, r.rows.slice(0, 5), r.rows.length).text;
  return {
    content: capped(`Chart shown to the user: ${type} chart "${String(title).slice(0, 200)}" with ${r.rows.length} points.\nFirst points:\n${preview}`),
    isError: false,
    artifact: { chart: { type, title: String(title).slice(0, 200), xName: r.columns[0], yName: r.columns[1], labels, values }, sql: cleanSql(sql) },
  };
}
