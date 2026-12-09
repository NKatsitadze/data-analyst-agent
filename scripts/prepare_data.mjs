// Builds the two real eval datasets from the original downloads (run scripts/fetch_raw.sh first).
//   owid_co2.csv        Our World in Data CO2 data, 1990-2022, a subset of columns (CC BY 4.0)
//   taxi_trips.parquet  a fixed 200,000-row random sample of NYC yellow taxi trips, January 2024
//   taxi_zones.csv      the NYC taxi zone lookup table (joins to the trips' location IDs)
// Deterministic: the sample uses a fixed seed, so re-running gives identical files.
import fs from "node:fs";
import path from "node:path";
import { openDuck, ROOT } from "../eval/lib/duck.js";

const RAW = path.join(ROOT, "data/raw");
const OUT = path.join(ROOT, "web/samples");
// The Node build of DuckDB writes COPY output straight to the real file system, but can't overwrite a file: it
// leaves a tmp_ file and keeps the old one. So delete the outputs first, and check no tmp_ file is left.
for (const f of ["owid_co2.csv", "taxi_trips.parquet"]) fs.rmSync(path.join(OUT, f), { force: true });
const d = await openDuck();
for (const f of ["owid-co2-data.csv", "yellow_tripdata_2024-01.parquet"]) d.registerFile(f, fs.readFileSync(path.join(RAW, f)));

d.query(`COPY (
  SELECT country, year, iso_code, population, gdp, co2, co2_per_capita, coal_co2, oil_co2, gas_co2, cement_co2,
         share_global_co2
  FROM read_csv('owid-co2-data.csv')
  WHERE year BETWEEN 1990 AND 2022
  ORDER BY country, year
) TO '${path.join(OUT, "owid_co2.csv")}' (HEADER)`);

d.query(`COPY (
  SELECT * FROM (SELECT * FROM read_parquet('yellow_tripdata_2024-01.parquet') USING SAMPLE 200000 ROWS (reservoir, 42))
  ORDER BY tpep_pickup_datetime, tpep_dropoff_datetime, PULocationID, DOLocationID, total_amount
) TO '${path.join(OUT, "taxi_trips.parquet")}' (FORMAT parquet, COMPRESSION zstd)`);

fs.copyFileSync(path.join(RAW, "taxi_zone_lookup.csv"), path.join(OUT, "taxi_zones.csv"));
if (fs.readdirSync(OUT).some((f) => f.startsWith("tmp_"))) throw new Error("DuckDB left a tmp_ file in web/samples");
for (const f of ["owid_co2.csv", "taxi_trips.parquet", "taxi_zones.csv"])
  console.log(f, (fs.statSync(path.join(OUT, f)).size / 1e6).toFixed(2), "MB");
