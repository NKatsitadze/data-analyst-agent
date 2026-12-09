// SQL helpers shared by the website, the gold-answer script and the eval, so all three load and query data the
// same way. Every function takes a `db` with one method: `await db.query(sql)` -> {columns, rows}, where rows are
// arrays of plain values (strings, numbers, null).

export const MAX_ROWS = 50; // rows of a result the model sees
export const MAX_CHARS = 8000; // characters of a result the model sees
const MAX_CELL = 200; // characters of one value the model sees

// Turns a file name into a safe, unique table name: "Sales 2024 (final).csv" -> "sales_2024_final".
export function tableName(fileName, taken = []) {
  let base = fileName.replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!base || /^[0-9]/.test(base)) base = "t_" + base;
  base = base.slice(0, 48);
  let name = base;
  for (let i = 2; taken.includes(name); i++) name = `${base}_${i}`;
  return name;
}

export const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
export const quoteText = (s) => `'${String(s).replaceAll("'", "''")}'`;

export const isParquet = (fileName) => /\.parquet$/i.test(fileName);
export const isJson = (fileName) => /\.(json|jsonl|ndjson)$/i.test(fileName);
export const SUPPORTED = /\.(csv|tsv|txt|parquet|json|jsonl|ndjson)$/i; // what loadFile reads (Excel is converted to CSV first)

const MAX_JSON_OBJECT = 256 * 1024 * 1024; // bytes; a file that is one big object ({"data": [...]}) counts as one

// Run first, before any file is loaded: the json extension reads JSON files and powers the read-only check. The
// wasm build downloads it on first use, which the sandbox would block later.
export const SETUP_SQL = ["INSTALL json", "LOAD json"];

// Makes a registered file queryable as a table. db = {query}; head = the file's first characters (used for JSON).
// - Parquet becomes a view: DuckDB reads only the columns and row groups a query needs, straight from the file,
//   so files far bigger than memory work.
// - Delimited text and JSON (an array of objects, or one object per line) are copied into a table. Nested objects
//   become STRUCT columns and arrays LIST columns.
// - Column types are guessed from the first ~20,000 rows. If a later value doesn't fit (a "n/a" among numbers),
//   loading fails; then every row is read first, and that column loads as text (CSV) or JSON instead. Files that
//   load the fast way load exactly as before.
// - A JSON file holding one object with one list of records ({"data": [{...}, ...], "page": 1}, a common API
//   shape) would be a single row; the records become the table instead, and the object's other fields are dropped.
export async function loadFile(db, fileName, table, head = "") {
  const t = quoteIdent(table), f = quoteText(fileName);
  if (isParquet(fileName)) return void await db.query(`CREATE VIEW ${t} AS SELECT * FROM read_parquet(${f})`);
  const json = isJson(fileName);
  const read = (more) => (json ? `read_json(${f}, maximum_object_size = ${MAX_JSON_OBJECT}${more})` : `read_csv(${f}${more})`);
  try {
    await db.query(`CREATE TABLE ${t} AS SELECT * FROM ${read("")}`);
  } catch {
    await db.query(`CREATE TABLE ${t} AS SELECT * FROM ${read(", sample_size = -1")}`);
  }
  if (!json || !String(head).trim().startsWith("{")) return;
  const n = Number((await db.query(`SELECT count(*) FROM ${t}`)).rows[0][0]);
  const lists = (await db.query(`SELECT column_name, column_type FROM (DESCRIBE ${t})`)).rows
    .filter(([, type]) => /^STRUCT\(.*\)\[\]$/s.test(type));
  if (n === 1 && lists.length === 1) {
    await db.query(`CREATE OR REPLACE TABLE ${t} AS SELECT u.* FROM (SELECT unnest(${quoteIdent(lists[0][0])}) AS u FROM ${t})`);
  }
}

// Run after every file is loaded: the sandbox. No query may read any file or URL afterwards, except the Parquet
// files behind the views (allowed_paths), and none of this can be switched back.
export function sandboxSql(fileNames) {
  const parquet = fileNames.filter(isParquet);
  return [...(parquet.length ? [`SET allowed_paths = [${parquet.map(quoteText).join(", ")}]`] : []),
    "SET enable_external_access = false", "SET lock_configuration = true"];
}

// Strips trailing semicolons and whitespace; the query is later wrapped in a subquery.
// Trailing comments go too ("SELECT 1; -- note"), since the semicolon would otherwise end up inside the subquery.
// A small scanner skips 'strings', "names" and comments, so ; and -- inside a string are kept.
export function cleanSql(sql) {
  let text = String(sql);
  for (;;) {
    const { end, semicolon } = lastCode(text);
    const next = text.slice(0, semicolon ? end - 1 : end);
    if (next === text) return text.trim();
    text = next;
  }
}

// Where the code ends: the index just after its last character that isn't whitespace or inside a comment, and
// whether that character is a semicolon (not one inside a string or a quoted name).
function lastCode(s) {
  let end = 0, semicolon = false;
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "-" && s[i + 1] === "-") { const n = s.indexOf("\n", i); i = n < 0 ? s.length : n; continue; }
    if (c === "/" && s[i + 1] === "*") { const n = s.indexOf("*/", i + 2); i = n < 0 ? s.length : n + 2; continue; }
    if (c === "'" || c === '"') { // a quote is closed by the same quote; doubled ('' or "") is an escaped one
      let j = i + 1;
      while (j < s.length && !(s[j] === c && s[j + 1] !== c)) j += s[j] === c ? 2 : 1;
      i = end = Math.min(j + 1, s.length);
      semicolon = false;
      continue;
    }
    if (!/\s/.test(c)) { end = i + 1; semicolon = c === ";"; }
    i++;
  }
  return { end, semicolon };
}

// Read-only check done by DuckDB's own parser: json_serialize_sql() serializes SELECT statements only (DESCRIBE
// and SUMMARIZE count as SELECT), and returns an error for anything else. Exactly one statement is allowed.
export async function checkReadOnly(db, sql) {
  const text = cleanSql(sql);
  if (!text) return "Empty query.";
  const { rows } = await db.query(`SELECT json_serialize_sql(${quoteText(text)}) AS j`);
  let parsed;
  try { parsed = JSON.parse(rows[0][0]); } catch { return "Could not parse the query."; }
  if (parsed.error) {
    return /Only SELECT/i.test(parsed.error_message || "")
      ? "Only read-only queries are allowed: one SELECT (or WITH ... SELECT) statement."
      : `Syntax error: ${parsed.error_message}`;
  }
  if (!Array.isArray(parsed.statements) || parsed.statements.length !== 1) return "Send exactly one SQL statement.";
  return null;
}

// Runs a read-only query and returns what the model sees: a compact text table, capped in rows and characters.
// DuckDB itself turns every value into text (exact decimals, ISO dates), so nothing is lost in JavaScript.
export async function runForModel(db, sql) {
  const text = cleanSql(sql);
  const res = await db.query(`SELECT COLUMNS(*)::VARCHAR FROM (\n${text}\n) LIMIT ${MAX_ROWS + 1}`);
  let total = res.rows.length;
  if (total > MAX_ROWS) {
    const c = await db.query(`SELECT count(*) FROM (\n${text}\n)`);
    total = Number(c.rows[0][0]);
  }
  return formatTable(res.columns, res.rows.slice(0, MAX_ROWS), total);
}

const cell = (v) => {
  if (v === null || v === undefined) return "NULL";
  const s = String(v).replace(/\s*\n\s*/g, " ");
  return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + "…" : s;
};

export function formatTable(columns, rows, total = rows.length) {
  const lines = [columns.map(cell).join(" | ")];
  let shown = 0;
  let size = lines[0].length;
  for (const r of rows) {
    const line = r.map(cell).join(" | ");
    if (size + line.length + 1 > MAX_CHARS) break;
    lines.push(line);
    size += line.length + 1;
    shown++;
  }
  const note = shown < total ? `(showing first ${shown} of ${total} rows)` : `(${total} row${total === 1 ? "" : "s"})`;
  return { text: lines.join("\n") + "\n" + note, columns, rows: rows.slice(0, shown), total };
}
