# Big-file test

How large a file the in-browser agent handles, and how fast. The input is real NYC yellow taxi trips for 2024,
combined into one Parquet file per size by `scripts/make_big.mjs` from the TLC downloads (git-ignored, ~700 MB).
`tests/bigfile_test.mjs` runs it free with the mock model:
- it uploads the file through the page's file input in headless Chrome,
- it waits until the data is ready,
- it runs one full scan over every row (average fare by hour of day).

Raw numbers: `eval/bigfile_results.json`.

## Results (2026-12-09, Chrome on a MacBook)

| File | Rows | Size | Before: loaded into memory | After: read lazily from disk | Full scan |
|---|---|---|---|---|---|
| 1 month | 3.0M | 45 MB | loads in 2.5 s | loads in 1.6 s | 0.6 s |
| 3 months | 9.6M | 146 MB | loads in 2.8 s | loads in 0.5 s | 0.9 s |
| 6 months | 20.3M | 310 MB | **out of memory** (3.1 GB DuckDB-wasm limit) | loads in 0.5 s | 1.4 s |
| 12 months | 41.2M | 630 MB | — | loads in 0.5 s | 2.5 s |

## Live check with the real model (2026-12-09)

On the live site, with the 12-month file (41,169,720 rows, 630 MB) and the question "How did the number of trips
change month by month in 2024?":
- **Load:** 2.0 s.
- **Answer:** 37 s, 5 model calls, **$0.0017**. A line chart was drawn, and every number was traced to a query
  result.
- **The numbers:** all 12 monthly counts match an independent recount in Node exactly. The agent also dropped stray
  rows dated outside 2024 (2002–2009, 2023, 2025–2026) and checked for duplicates.
- **One wrong sentence:** the summary says trips "ended near the start-of-year level", but December (3.67M) is 24%
  above January (2.96M). The grounding check verifies numbers, not the words around them. A wrong comparison built
  from correct numbers passes it.

## What changed

At first, every file was loaded into an in-memory table. A 310 MB Parquet file expands past the browser's ~3 GB
limit for DuckDB-wasm, so loading failed. The fix has two parts:
- **Parquet files become views, not tables.** DuckDB reads only the columns and row groups a query needs.
- **The browser registers the file as a file handle.** DuckDB reads byte ranges straight from the visitor's disk,
  instead of the page copying the whole file into memory.

**Keeping the sandbox.** The sandbox normally blocks all file access. Views over files need some access, so
DuckDB's `allowed_paths` setting is used to allow exactly the uploaded Parquet files, then the configuration is
locked. A unit test checks that other files, URLs and local paths are still refused.

**Limits.**
- CSV, Excel and JSON files are still loaded into memory, because text formats can't be read lazily. A file of a
  few hundred MB is the practical limit (and 256 MB for a JSON file that is one wrapper object).
- The 20 s query timeout still applies.

**No change to results.** The eval's gold answers are byte-identical after the change, since the same data is read.
