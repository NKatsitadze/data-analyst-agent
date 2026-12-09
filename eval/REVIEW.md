# Question review

| Date | Reviewer | Questions | Result | Time |
|---|---|---|---|---|
| 2026-12-09 | Nika | all 60 (20 dev, 40 test) | 60 OK, 0 problems | ~8 min (13:07–13:15, about 8 s per question) |
| 2026-12-09 | Nika | 20 nested-JSON questions (5 json_dev, 15 json_test) | 20 OK, 0 problems | ~2 min (20:26–20:28 UTC, about 6.5 s per question) |

How: on the review page (https://claude.ai/artifact/6hSsxqMAJJDXz9eJP21p2p; for the JSON questions,
https://claude.ai/artifact/ETT8wdSACTGx3NEsPD6QLT), each card showed the question, the expected
answer, and the reference SQL. The criteria were: one sensible reading, and an expected answer that looks right.

What the reviewer did not do: re-derive the answers by hand. Correctness of the gold answers rests on the reference SQL,
plus a second, independent SQL that agrees for all 30 messy-data questions (`eval/make_gold.js`).

From this review on, the **test split is frozen**, and so is json_test. Don't change test questions or their gold answers. If a test
gold answer later turns out to be wrong, fix it in a separate, recorded change and say so in RESULTS.md.
