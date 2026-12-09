// Builds the big-file test inputs from the raw TLC downloads (git-ignored): 1, 3, 6 and 12 months of yellow taxi trips,
// each as one Parquet file. Run scripts/fetch_raw.sh plus the extra months first (see eval/BIGFILE.md).
import fs from "node:fs";
import path from "node:path";
import { ROOT, openDuck } from "../eval/lib/duck.js";

const RAW = path.join(ROOT, "data/raw");
const OUT = path.join(RAW, "big");
const months = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
const d = await openDuck();
for (const m of months) d.registerFile(`m${m}.parquet`, fs.readFileSync(path.join(RAW, `yellow_tripdata_2024-${m}.parquet`)));
for (const n of [1, 3, 6, 12]) {
  const out = path.join(OUT, `taxi_${n}_months.parquet`);
  fs.rmSync(out, { force: true }); // DuckDB's Node build can't overwrite (see prepare_data.mjs)
  const files = months.slice(0, n).map((m) => `'m${m}.parquet'`).join(", ");
  const t0 = Date.now();
  d.query(`COPY (SELECT * FROM read_parquet([${files}], union_by_name = true)) TO '${out}' (FORMAT parquet, COMPRESSION zstd)`);
  const rows = d.query(`SELECT count(*) FROM read_parquet('${out}')`).rows[0][0];
  console.log(`taxi_${n}_months.parquet: ${rows.toLocaleString("en-US")} rows, ${(fs.statSync(out).size / 1e6).toFixed(0)} MB, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
