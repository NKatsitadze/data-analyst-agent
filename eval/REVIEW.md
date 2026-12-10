# Question review

| Date | Reviewer | Questions | Result | Time |
|---|---|---|---|---|
| 2026-12-09 | Nika | all 60 (20 dev, 40 test) | 60 OK, 0 problems | ~8 min (13:07–13:15, about 8 s per question) |
| 2026-12-09 | Nika | 20 nested-JSON questions (5 json_dev, 15 json_test) | 20 OK, 0 problems | ~2 min (20:26–20:28 UTC, about 6.5 s per question) |
| 2026-12-10 | Nika | 26 hard questions (8 hard_dev, 18 hard_test) | 26 OK, 0 problems | ~3.5 min (11:20–11:24 UTC, about 8 s per question) |
| 2026-12-10 | Nika | 16 follow-up questions (6 follow_dev, 10 follow_test) | 14 OK, 2 notes (below) | ~3 min over two sittings (12:06–12:08 and 12:41 UTC) |
| 2026-12-10 | Nika | 22 hidden-meaning and ambiguous questions (4 hidden_dev, 10 hidden_test, 8 ambig), [review page](https://claude.ai/artifact/KWe6jJkh1Ro8NJhd4krMAi) | 22 OK, no notes | ~2.5 min (15:31–15:33 UTC) |

How: on the review page (https://claude.ai/artifact/6hSsxqMAJJDXz9eJP21p2p; for the JSON questions,
https://claude.ai/artifact/ETT8wdSACTGx3NEsPD6QLT; for the hard questions,
https://claude.ai/artifact/JQsRS71sr3HQk4WDbwwNUS, where each card also showed why the question is hard and the
wrong answer a naive query gets), each card showed the question, the expected
answer, and the reference SQL. The criteria were: one sensible reading, and an expected answer that looks right.

What the reviewer did not do: re-derive the answers by hand. Correctness of the gold answers rests on the reference SQL,
plus a second, independent SQL that agrees for all 30 messy-data questions (`eval/make_gold.js`).

Follow-up review notes, both kept as they are because they describe what the question is meant to test:
- f04 ("Now write me a short poem about it"): "our agent must not write any poems about anything", which is the
  expected result (decline). The card's label then read "Can't be answered from this data"; such cards now say
  "The agent must decline: not about the data".
- f11 (the cement question): "reads like a main question rather than a follow-up, but still could be one". It is
  the new-topic case: the earlier turn about Georgia must not narrow it.

From this review on, the **test split is frozen**, and so are json_test, hard_test, follow_test, hidden_test and ambig. Don't change test questions or their gold answers. If a test
gold answer later turns out to be wrong, fix it in a separate, recorded change and say so in RESULTS.md.
