# Eval results

Each run is in `eval/runs/<dir>/` (`summary.json`, `results.jsonl`; traces are git-ignored). Costs are real API
costs from token usage. Over answered, answerable questions, two grounding rates are reported
(`web/agent/verify.js`):

- **Value grounded:** the answer's headline value appears in a tool result.
- **All numbers grounded:** every number in the answer's text does too. Dates, clock times and labels like
  "3-letter" are not counted as claims.

## Headline (frozen test split, 40 questions, 3 runs)

| | Run 1 | Run 2 | Run 3 | Overall |
|---|---|---|---|---|
| Correct | 38/40 | 38/40 | 39/40 | **115/120 = 95.8%** (range 95.0–97.5%) |
| Value grounded | 100% | 100% | 100% | **100%** |
| All numbers grounded | 83.8% | 78.4% | 78.4% | ~80% |
| Avg steps (model calls) | 3.98 | 4.08 | 3.95 | ~4.0 |
| Cost | $0.048 | $0.036 | $0.034 | **~$0.001 per question** |
| Avg time per question | 8.1 s | 8.2 s | 7.9 s | ~8 s |

Model `claude-haiku-5-5`, effort `medium`, prompt v1, 8-step limit. API failures: 0. Unanswerable questions
declined: 3/3 in every run.

## All runs

| Date | Run | Split | Model / effort / prompt | Accuracy | Value grounded | All numbers grounded | Avg steps | Cost total | Avg s |
|---|---|---|---|---|---|---|---|---|---|
| 2026-12-09 | 13-21-dev-baseline | dev (20) | Haiku 5.5 / medium / v1 | 20/20 | 94.1% | 94.1% | 3.35 | $0.019 | 7.3 |
| 2026-12-09 | 13-27-dev-effort-low | dev (20) | Haiku 5.5 / low / v1 | 20/20 | 94.1% | 94.1% | 3.15 | $0.017 | 5.7 |
| 2026-12-09 | 13-28-test-final-1 | test (40) | Haiku 5.5 / medium / v1 | 38/40 | 100% | 83.8% | 3.98 | $0.048 | 8.1 |
| 2026-12-09 | 13-30-test-final-2 | test (40) | Haiku 5.5 / medium / v1 | 38/40 | 100% | 78.4% | 4.08 | $0.036 | 8.2 |
| 2026-12-09 | 13-32-test-final-3 | test (40) | Haiku 5.5 / medium / v1 | 39/40 | 100% | 78.4% | 3.95 | $0.034 | 7.9 |

## What the misses are

**All 5 test misses (t02 in all 3 runs, t11 once, t16 once) are the same kind: data cleaning the question didn't
ask for.**
- The agent dropped rows it judged invalid and answered with the cleaned figure: a 15,400-mile trip, zero-distance
  trips, negative totals (refunds), impossible speeds.
- Each time it also stated the figure for all rows in its text. For example: "The average trip distance is 3.29
  miles… Including everything gives 3.30 miles."
- The gold answer uses all rows, which is what the question literally asks.
- Triage: the agent is not wrong about the data. It is the question's wording versus the agent's judgment. The
  scorer counts these as wrong. The test set and its gold answers stay frozen.

**One real flaw found while reading these traces.** In run 3 (t02), the answer says the 15,400-mile trip was
excluded, but the SQL behind it didn't exclude it. The explanation text isn't checked against the queries, only the
numbers are.

**Grounding.** The headline value always came from a query on test. Most ungrounded numbers are side remarks
computed in the model's head, such as "I removed 45 duplicate rows" (5,550 − 5,505). They are correct, but the
prompt asks for every number to come from SQL. One dev case (s08, 118 = 113 + 5) was the headline value itself.

**Measurement fixes, made after the runs and applied to all runs by re-grading saved traces (`eval/regrade.js`; no
agent change and no new API calls):**
- **"million" as the data's unit:** "12.066 million tonnes" no longer reads as 12,066,000.
- **Non-claims:** dates, clock times and labels aren't counted as claims. Before this fix, the test runs showed
  75.7% / 73.0% / 73.0% "all numbers grounded".

## Effort experiment (dev)

- `low` matched `medium` on accuracy (20/20) at 14% lower cost and 22% less time.
- Dev is saturated, so it can't show an accuracy difference. The test runs therefore used the setting chosen before
  testing, `medium`.

## If the prompt changes (v2)

The test split has now been seen. A v2 prompt would need new held-out questions to measure it honestly. Ideas from
the misses:
- Answer the question as asked on all rows, and give the cleaned figure as a note.
- Compute side numbers in SQL too.
