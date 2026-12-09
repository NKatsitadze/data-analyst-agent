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

// SQL that makes a registered file queryable as a table. Supported: .csv, .tsv, .txt (delimited text), .parquet.
// Parquet becomes a view: DuckDB reads only the columns and row groups a query needs, straight from the file, so
// files far bigger than memory work. Delimited text can't be read that way and is loaded into a table.
export function loadSql(fileName, table) {
  return isParquet(fileName)
    ? `CREATE VIEW ${quoteIdent(table)} AS SELECT * FROM read_parquet(${quoteText(fileName)})`
    : `CREATE TABLE ${quoteIdent(table)} AS SELECT * FROM read_csv(${quoteText(fileName)})`;
}

// Run after every file is loaded. First load the json extension (the read-only check needs it; the wasm build
// downloads it on first use, which the sandbox would block). Then the sandbox: no query may read any file or URL
// afterwards, except the Parquet files behind the views (allowed_paths), and none of this can be switched back.
export function sandboxSql(fileNames) {
  const parquet = fileNames.filter(isParquet);
  return ["INSTALL json", "LOAD json",
    ...(parquet.length ? [`SET allowed_paths = [${parquet.map(quoteText).join(", ")}]`] : []),
    "SET enable_external_access = false", "SET lock_configuration = true"];
}

// Strips trailing semicolons and whitespace; the query is later wrapped in a subquery.
export const cleanSql = (sql) => String(sql).trim().replace(/;+\s*$/, "").trim();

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
