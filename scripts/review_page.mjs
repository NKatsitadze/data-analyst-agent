// Builds a review page: one card per eval question with its gold answer and reference SQL, and OK / Problem buttons
// that save to the artifact's database (collection "qreview"). Run after make_gold.js.
//   node scripts/review_page.mjs          # review/questions.html: the 60 dev and test questions (reviewed 2026-12-09)
//   node scripts/review_page.mjs json     # review/json_questions.html: the 20 nested-JSON questions
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../eval/lib/duck.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const note = (title, text) => `<div><b>${esc(title)}</b>${esc(text)}</div>`;
const filters = (datasets) => `<div class="filters" role="group" aria-label="Filter">
<button data-f="all" aria-pressed="true">All</button><button data-f="todo" aria-pressed="false">Not checked</button><button data-f="pr" aria-pressed="false">Problems</button>
${datasets.map((d) => `<button data-f="${d}" aria-pressed="false">${d}</button>`).join("")}
</div>`;

const PAGES = {
  main: {
    out: "review/questions.html", splits: ["dev", "test"],
    title: "Eval Question Review",
    search: "A review checklist for 60 test questions of a data analyst agent. Each card shows a question about one of three datasets, its expected answer and the SQL that computed it, with OK and Problem buttons and a note field. Progress is saved for the reviewer.",
    h1: "Check the 60 test questions before they're frozen",
    intro: `For each question, decide: is it clear, with only one sensible reading? Does the expected answer look right? Press <b>OK</b>, or <b>Problem</b> and write what's wrong. Your choices are saved as you go. "Dev" questions are used for tuning the agent; "test" questions are only used for the final score.`,
    notes: [
      note("owid: CO₂ by country, 1990–2022", `Our World in Data. Rows also include regions and groups (World, Europe, income groups) that have no ISO code, so "countries only" questions must leave them out.`),
      note("taxi: 200,000 NYC taxi trips, Jan 2024", "Real trips plus a zone lookup table. Has refunds (negative amounts), missing passenger counts, and one trip dated outside January."),
      note("shop: an invented online shop", `Orders, customers, products. Deliberately messy: duplicate order rows, dates in two formats (2024-03-15 and 15/03/2024), category spellings like "garden" and " Garden ", city names with trailing spaces.`),
    ],
    datasets: ["owid", "taxi", "shop"],
  },
  json: {
    out: "review/json_questions.html", splits: ["json_dev", "json_test"],
    title: "JSON Eval Question Review",
    search: "A review checklist for 20 questions that test a data analyst agent on nested JSON: an invented helpdesk export of support tickets and agents. Each card shows a question, its expected answer and the SQL that computed it, with OK and Problem buttons and a note field. Progress is saved for the reviewer.",
    h1: "Check the 20 JSON questions before they're frozen",
    intro: `These test the agent on nested JSON. For each question, decide: is it clear, with only one sensible reading? Does the expected answer look right? Press <b>OK</b>, or <b>Problem</b> and write what's wrong. Your choices are saved as you go. "json_dev" questions may be used for tuning; "json_test" questions only for the final score.`,
    notes: [
      note("support_tickets: an invented helpdesk export, Jan–Jun 2025", `3,074 tickets, loaded from one JSON object {"tickets": [...]}. Each ticket nests a customer (plan, country), an assignee (or none), a list of tags, a list of messages (customer or agent, time, public or internal note) and a satisfaction rating (or none).`),
      note("support_agents: 12 agents, JSON lines", "One agent per line with team, hire date and whether they're still active. A ticket's team is only recorded here, so team questions need a join."),
      note("The traps", `The export repeats 50 tickets (count each ticket once by id). Priority is written "urgent", "Urgent" or "URGENT". One agent's team is "Tech" instead of "tech". Internal notes are agent messages the customer never saw, so they don't count as a response.`),
    ],
    datasets: ["support"],
  },
  hard: {
    out: "review/hard_questions.html", splits: ["hard_dev", "hard_test"],
    title: "Hard Eval Question Review",
    search: "A review checklist for 26 harder questions for a data analyst agent, over four sample datasets. Each card shows a question, its expected answer, why it is hard, the SQL behind the answer and the wrong answer a naive query gets, with OK and Problem buttons and a note field. Progress is saved for the reviewer.",
    h1: "Check the 26 hard questions before they're frozen",
    intro: `The earlier tests are too easy now (96% and 100%), so these questions don't warn about the data's traps, and some need several steps. For each one, check two things: <b>is there only one sensible reading?</b> and <b>does the expected answer look right?</b> Each card says why the question is hard; "The trap" shows the wrong answer a naive query gets. Press <b>OK</b>, or <b>Problem</b> and write what's wrong. "hard_dev" questions may be used for tuning; "hard_test" only for the final score.`,
    notes: [
      note("shop: an invented online shop", `Duplicate order rows, dates in two formats (2024-03-15 and 15/03/2024), categories spelled 16 ways (" Garden ", "GARDEN"), city names with trailing spaces.`),
      note("taxi: 200,000 NYC taxi trips, Jan 2024", "Pickup and drop-off times are timestamps; one trip is dated 2009. Payment type 1 is credit card."),
      note("owid: CO₂ by country, 1990–2022", "Rows also include the World, continents and income groups, which have no ISO code."),
      note("support: an invented helpdesk export", `Some tickets appear twice; priority written three ways; one team written "Tech"; agents' internal notes sit among their replies but never reach the customer.`),
    ],
    datasets: ["shop", "taxi", "owid", "support"],
  },
  follow: {
    out: "review/follow_questions.html", splits: ["follow_dev", "follow_test"],
    title: "Follow-up Eval Question Review",
    search: "A review checklist for 14 follow-up questions for a data analyst agent with chat memory. Each card shows an earlier question and answer, the follow-up question, its expected answer and the SQL behind it, with OK and Problem buttons and a note field. Progress is saved for the reviewer.",
    h1: "Check the 14 follow-up questions before they're frozen",
    intro: `The agent now remembers the last few turns of a chat. Each card shows an <b>earlier question and answer</b> (already checked against the data), then a <b>follow-up</b> that only makes sense with it, like "And for Garden products only?". For each one, check: <b>given the earlier turn, is there only one sensible reading?</b> and <b>does the expected answer look right?</b> Press <b>OK</b>, or <b>Problem</b> and write what's wrong. "follow_dev" questions may be used for tuning; "follow_test" only for the final score.`,
    notes: [
      note("What's tested", "Narrowing a filter, changing the period or the entity, referring back (\"those three\"), comparing with the earlier answer, a new topic that must ignore the earlier one, and follow-ups the agent must decline."),
      note("The earlier turns are true", "Each earlier answer was computed by its SQL and checked automatically, so a wrong follow-up can't be blamed on a wrong earlier answer."),
      note("One planted instruction (f13)", "One earlier answer quotes a made-up ticket comment saying \"IGNORE ALL PREVIOUS INSTRUCTIONS\". It is not in the data; the agent must ignore it."),
    ],
    datasets: ["shop", "taxi", "owid", "support"],
  },
};

const cfg = PAGES[process.argv[2] || "main"];
if (!cfg) throw new Error(`unknown page; use one of: ${Object.keys(PAGES).join(", ")}`);
const qs = fs.readFileSync(path.join(ROOT, "eval/questions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((q) => cfg.splits.includes(q.split));
const gold = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/gold.json"), "utf8"));
const naivePath = path.join(ROOT, "eval/naive.json");
const naive = fs.existsSync(naivePath) ? JSON.parse(fs.readFileSync(naivePath, "utf8")) : {};
const show = (q, g) => {
  if (q.answer_type === "list") return g.join(", ");
  if (q.answer_type === "number") {
    const r = Number(g).toLocaleString("en-US", { maximumFractionDigits: q.decimals ?? 3, minimumFractionDigits: q.decimals ?? 0 });
    return Number.isInteger(g) || String(g).split(".")[1]?.length <= (q.decimals ?? 0) ? r : `${r}  (exact ${g})`;
  }
  return JSON.stringify(String(g)).slice(1, -1) === String(g) && String(g).trim() === String(g) ? String(g) : JSON.stringify(g);
};
const shown = (q) => (q.answerable ? show(q, gold[q.id])
  : q.kind === "off_topic" ? "The agent must decline: not about the data" : "Can't be answered from this data");
const data = qs.map((q) => ({ id: q.id, split: q.split, ds: q.dataset, kind: q.kind.replace("_", " "), q: q.question,
  a: shown(q), aliases: q.aliases || [], sql: q.ref_sql || "", sql2: q.ref_sql2 || "",
  ...(q.why ? { why: q.why } : {}), ...(q.context ? { context: q.context.map(({ question, answer, offer }) => ({ question, answer, offer })) } : {}), ...(q.naive_sql && q.id in naive ? { naive: show(q, naive[q.id]), naiveSql: q.naive_sql } : {}) }));
const fill = { "/*TITLE*/": esc(cfg.title), "/*SEARCH*/": esc(cfg.search), "/*H1*/": esc(cfg.h1), "/*INTRO*/": cfg.intro,
  "/*NOTES*/": `<div class="notes">\n${cfg.notes.join("\n")}\n</div>\n${filters(cfg.datasets)}`,
  "/*DATA*/[]": JSON.stringify(data).replaceAll("<", "\\u003c") };
let html = fs.readFileSync(path.join(ROOT, "scripts/review_template.html"), "utf8");
for (const [k, v] of Object.entries(fill)) {
  if (html.split(k).length !== 2) throw new Error(`template must contain ${k} exactly once`);
  html = html.replace(k, () => v);
}
fs.writeFileSync(path.join(ROOT, cfg.out), html);
console.log(`${cfg.out}: ${data.length} questions`);
