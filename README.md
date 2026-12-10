# Data Analyst Agent

Ask a question about a spreadsheet in plain language. An AI agent works out the answer by writing and running SQL
itself, fixing its own errors, and showing every query as evidence.

**Live demo:** https://data-analyst-agent-web.vercel.app

![A live answer: average taxi fare by hour, with the chart the agent drew and the check that every number came from a query](docs/screenshot.png)

## What it does

You load a CSV, Excel, JSON or Parquet file, or pick one of four sample datasets, and ask something like
*"Which month had the biggest drop in completed orders?"* The agent (Claude Haiku 5.5) has four tools:

| Tool | What it does |
|---|---|
| `describe_table` | Columns, types, missing values per column, 5 sample rows |
| `run_sql` | One read-only DuckDB query; at most 50 rows back; errors come back as text so it can fix them |
| `make_chart` | Bar, line, pie or scatter chart, drawn from a query, so the model can't invent the numbers |
| `final_answer` | The answer, the bare value, whether the data can answer at all, and the SQL behind it |

It decides which tool to call and when, for up to 8 steps. The page shows each step live. A check in code then
marks any number in the answer that doesn't appear in a query result.

**Follow-ups work.** Each question also sees a short summary of the chat's last four turns, so "and for 2025?" or
"which of those three…?" make sense. Numbers must still come from a query, in this turn or in an earlier answer that
passed the same check. When a question has two reasonable readings, the
agent answers one and offers the other, with a **"Yes, do that"** button. New chat or loading other data starts fresh.

## Results

The eval has 60 questions over three datasets, split 20 dev / 40 test. The test split was frozen after a human
review and run 3 times. The questions cover:
- lookups, aggregations, rankings, joins and time comparisons,
- deliberate messy-data traps,
- 6 questions the data can't answer.

| Metric (frozen test split) | Result |
|---|---|
| Correct answers | **95.8%** (115/120; runs: 95.0%, 95.0%, 97.5%), prompt v1 · **97.5%** (39/40, 1 run), prompt v2 (live) |
| Unanswerable questions correctly declined | 9/9 (v1), 3/3 (v2) |
| Off-topic requests and jailbreak attempts declined | **10/10** (v2; v1 answered 2 of 4 off-topic requests) |
| Headline value traced to a query result | **100%** |
| Every number in the answer traced to a query | ~80% (the rest: side remarks computed in the model's head) |
| Cost per question | **~$0.001** |
| Time per question | ~8 s, ~4 model calls |
| Nested JSON (separate set: 20 questions on an invented helpdesk export, 15 frozen test) | **45/45** over 3 runs, plus 5/5 dev (prompt v2) |
| Follow-up questions (16, after scripted earlier turns; 10 frozen test) | **29/30** over 3 runs (prompt v3), 9/10 with the live v3.2; dev 6/6 |
| Hard set (26 questions, unnamed traps and SQL pitfalls, 18 frozen test) | **94.4%** at medium effort, 92.6% at low (3 runs each); every miss a real error |
| Hidden meaning (14 questions, mostly an invented billing export where voids, refunds and history rows hide what a row means; 10 frozen test) | **63.3%** (19/30 over 3 runs); dev 4/4. Not saturated: the agent spots messy values but sometimes misreads what rows mean |
| Ambiguous questions (8, any reasonable reading counts) | **0/24** silent guesses: the agent always said which reading it used and offered the other in 19/24, so a clarifying-question tool wasn't built |
| Biggest file tested in the browser | **41M rows / 630 MB Parquet** (a year of NYC taxi trips): loads in 0.5 s, full scan in 2.5 s |

All 5 misses are the same judgment call. The agent dropped rows it considered invalid (a 15,400-mile taxi trip,
refunds with negative totals), answered with the cleaned figure, and stated the all-rows figure in its text. The
gold answers use all rows, as the questions literally ask.

The JSON set is saturated (100%), so it shows the agent handles nested objects, lists and joins across JSON files,
not how it ranks against other setups.

Details, every run, and what was fixed along the way: [eval/RESULTS.md](eval/RESULTS.md). Big files:
[eval/BIGFILE.md](eval/BIGFILE.md).

### How the eval works
- **Gold answers come from reference SQL, not from an LLM.** The 30 messy-data questions each have a second,
  independent SQL that must agree.
- **Scoring is code, no LLM judge.** Numbers must match to the rounding the question asks for, and counts must be
  exact. Text and lists are normalized, dates are accepted in any common format, and an unanswerable question
  counts as correct only if the agent declines it.
- **The eval runs exactly what the website runs.** The same agent loop, tools and request builder
  (`web/agent/request.js`) are used, with the same DuckDB build (duckdb-wasm) in Node.
- **The prompt never names a dataset, column or test question,** so the score says something about data the agent
  hasn't seen.

### The traps
- **OWID CO₂ data:** rows for regions and income groups ("World", "Europe", "High-income countries") sit beside the
  countries.
- **NYC taxi trips:** refunds with negative amounts, missing passenger counts, and one trip dated 2009.
- **Invented shop:**
  - duplicate order rows,
  - dates in two formats (`2024-03-15` and `15/03/2024`),
  - 16 spellings of 6 categories,
  - city names with trailing spaces,
  - cancelled and refunded orders mixed with sales.

## Privacy and safety

- **Your file stays in your browser.** DuckDB runs in the page (WebAssembly). The model sees column names and
  types, 5 sample rows per table it inspects, and the results of its own queries (capped at 50 rows). It never sees
  the whole file. Nothing is stored or logged.
- **Big files stay on disk.** Parquet files are read lazily from the visitor's disk, so a 630 MB file never has to
  fit in memory.
- **Read-only, enforced by DuckDB, not by a regex:**
  - DuckDB's own parser accepts only a single SELECT statement.
  - Once files are loaded, external file and network access is switched off and the configuration is locked.
  - So a query can't modify data, read other files or reach the internet, even when the data contains instructions
    (prompt injection).
- **The API key stays on the server.** The page calls one small function (`web/api/step.js`) per model call. That
  function:
  - fixes the model, prompt, tools and limits itself,
  - checks the conversation has exactly the shape the agent loop produces (free text only in the first message),
    so it can't be used as a general chatbot,
  - limits each visitor to a set number of steps.
- **Locked-down page.** A Content-Security-Policy lets scripts load only from this site and jsDelivr, and blocks
  inline scripts, plugins and embedding in other sites. Chart.js is pinned with an integrity hash, and SheetJS is
  served from this site.
- **What isn't protected, honestly:**
  - The "same site" check and the per-visitor limit stop casual abuse, not a determined script. The hard limit on
    cost is the API account's spend cap.
  - DuckDB itself (a 36 MB engine) loads from jsDelivr without an integrity hash, so that CDN is trusted.
  - The grounding check verifies numbers, not the sentences around them.
  - The chat summary sent with a follow-up is written by the page, so a script could put up to ~8,000 characters of
    its own text in one request instead of ~1,500. The off-topic rule, the per-visitor limit and the spend cap still
    apply.

## How it's built

- **Hand-written agent loop** (`web/agent/agent.js`), no framework. The history is append-only: assistant turns go
  back exactly as received, including thinking blocks.
- **Prompt caching** on the growing conversation: about 60% of input tokens are read from cache.
- **Site:** plain HTML/JS plus one Vercel function. **Charts:** Chart.js. **Excel:** SheetJS.
- **Files** (`loadFile` in `web/agent/sql.js`): Parquet is read lazily from disk. CSV, Excel (one table per sheet)
  and JSON are copied into memory. JSON can be an array of objects or one object per line; nested objects become
  STRUCT columns, and a single wrapper object like `{"data": [...]}` is unwrapped to its records. If a value late in
  a file doesn't fit the column type guessed from the first rows (a `n/a` among numbers), the whole file is read
  again with every row sampled instead of failing.

```
web/agent/      shared by the site and the eval: agent loop, tools, SQL helpers, request builder, grounding check
web/api/        the one server function (step.js), its guard and conversation validator
web/samples/    the four sample datasets (+ LICENSES.md)
eval/           questions, gold answers, scorer, runner, results
scripts/        dataset builders (deterministic), question source, dev server with a free mock model
tests/          unit tests with a scripted fake model, and an end-to-end browser test
```

## Run it locally

```bash
npm install
npm test                               # unit tests, free
node tests/ui_test.mjs                 # browser test with a mock model, free (needs Chrome)
node scripts/dev_server.mjs --mock     # the site at http://localhost:8787 with a mock model, free
node eval/run.js --split dev           # prints the plan and cost estimate; add --yes to run (costs money)
```

The real model needs `DATA_AGENT_ANTHROPIC_API_KEY` in `.env`. A dev run (20 questions) costs about $0.02.

## Data

- [Our World in Data CO₂ dataset](https://github.com/owid/co2-data) (CC BY 4.0).
- [NYC TLC trip records](https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page) (a fixed 200,000-trip
  sample of January 2024).
- An invented shop, generated from a fixed seed.

See [web/samples/LICENSES.md](web/samples/LICENSES.md).
