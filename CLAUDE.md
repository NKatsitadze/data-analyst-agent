# Project: Data Analyst Agent

Upload a spreadsheet (or pick a sample), ask a question in plain language, and a Claude Haiku 5.5 agent answers
by writing and running SQL itself, with the queries as evidence. DuckDB runs in the visitor's browser; only
column names, a few sample rows and size-capped query results reach the model. Portfolio project: the point is a
*measured* agent (accuracy, steps, cost on a frozen test set), not "better than ChatGPT".

## Architecture
- `web/agent/` is shared by the website and the eval, so the eval measures exactly what the site runs:
  - `request.js` builds every model request (model, prompt, tools, effort, caching), in one place.
  - `agent.js` holds the hand-written tool loop.
  - `tools.js` holds the tools.
  - `sql.js` holds loading, the sandbox, the read-only check and result formatting.
  - `verify.js` holds the grounding check.
- `web/api/step.js` is a thin proxy. It makes one model call per request and checks the conversation's shape.
- `eval/` holds:
  - the datasets, which `scripts/` builds deterministically,
  - `questions.jsonl` (made by `scripts/write_questions.py`),
  - `gold.json` (made by `eval/make_gold.js`),
  - `score.js` and `run.js`.
- DuckDB runs as duckdb-wasm everywhere. In Node it uses the blocking build (`eval/lib/duck.js`).

## Rules
- Never run anything that costs API money (Claude calls, evals, live searches) without Nika's explicit OK for that
  run and a cost estimate first.
- Tune only on the dev split. The test split is frozen after Nika's review (review page:
  https://claude.ai/artifact/6hSsxqMAJJDXz9eJP21p2p) and runs only for the final measurement. The same holds for
  json_dev / json_test (nested-JSON questions; review page: https://claude.ai/artifact/ETT8wdSACTGx3NEsPD6QLT)
  and hard_dev / hard_test (harder questions with unnamed traps; review page:
  https://claude.ai/artifact/JQsRS71sr3HQk4WDbwwNUS)
  and follow_dev / follow_test (follow-ups after scripted earlier turns; review page:
  https://claude.ai/artifact/P6rCVzQtmr5zy1vzygiWQt)
  and hidden_dev / hidden_test (meaning hidden in codes, lookups and history rows; mostly the eval-only billing data in
  `eval/data`) plus ambig (ambiguous questions, measurement only, never tuned on; review page:
  https://claude.ai/artifact/KWe6jJkh1Ro8NJhd4krMAi).
- Prompt and tool changes must be general: never name a dataset, column or eval question in the prompt.
- Keep message history append-only: send assistant turns back exactly as received (thinking blocks included),
  cap tool results when they're created, and add reminders as new blocks.
- The API key lives only in Vercel/env as `DATA_AGENT_ANTHROPIC_API_KEY`. Never commit `.env`.
- Every dataset needs an open license, recorded in `web/samples/LICENSES.md`.
- Use they/them for Nika.
