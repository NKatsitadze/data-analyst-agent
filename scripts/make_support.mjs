// Generates the synthetic "support" dataset: a helpdesk's JSON export, with deliberate, realistic mess, from a
// fixed seed. It exists to test the agent on nested JSON.
//   support_tickets.json  an API-style export: {"exported_at", "page_size", "tickets": [...]}, ~3,000 tickets from
//                         Jan-Jun 2025. Each ticket nests a customer object, an assignee object (or null), a tags
//                         list, a messages list (author, time, public flag) and a satisfaction object (or null).
//     - ~1.5% of tickets appear twice (the export's pages overlapped): count each ticket once by id
//     - priority has inconsistent casing ("high", "High", "HIGH")
//     - agents' messages include internal notes (public: false), which the customer never saw
//     - planted patterns: an outage in the week of 17 March 2025; chat answered fastest; enterprise answered faster
//   support_agents.jsonl  one agent per line (JSON lines): id, name, team, hired_on, active. Team is only here,
//                         so questions by team need a join. One agent's team is written "Tech" instead of "tech".
// Everything is invented; names are combinations from short lists, not real people.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../eval/lib/duck.js";

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261210);
const pick = (a) => a[Math.floor(rand() * a.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const weighted = (pairs) => { let r = rand(); for (const [v, w] of pairs) { if ((r -= w) < 0) return v; } return pairs[0][0]; };
// Log-normal-ish delay in hours around a median.
const delay = (median) => median * Math.exp((rand() + rand() + rand() - 1.5) * 1.2);
const HOUR = 3600 * 1000;
const iso = (ms) => new Date(Math.round(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

// Agents
const AGENTS = [
  ["A01", "Nino Beridze", "billing", "2022-03-01", true], ["A02", "Levan Lomidze", "billing", "2023-06-12", true],
  ["A03", "Tamar Dvali", "billing", "2021-11-08", false], ["A04", "Saba Nozadze", "billing", "2024-09-02", true],
  ["A05", "Mariam Chikovani", "tech", "2020-05-18", true], ["A06", "David Kapanadze", "tech", "2022-01-10", true],
  ["A07", "Elene Maisuradze", "Tech", "2023-02-20", true], ["A08", "Irakli Tsiklauri", "tech", "2021-08-30", false],
  ["A09", "Keti Abuladze", "tech", "2024-04-15", true], ["A10", "Gio Gelashvili", "general", "2022-10-03", true],
  ["A11", "Salome Bolkvadze", "general", "2023-09-25", true], ["A12", "Lasha Jgharkava", "general", "2024-01-08", true],
].map(([id, name, team, hired, active]) => ({ id, name, team, hired, active }));
// The two inactive agents left during the period: they get no tickets created after they left.
const LEFT = { A03: Date.UTC(2025, 2, 31), A08: Date.UTC(2025, 1, 28) };
const agentsFor = (team, t) => AGENTS.filter((a) => a.team.toLowerCase() === team && (!LEFT[a.id] || t < LEFT[a.id]));

// Customers
const FIRST = ["Nino", "Giorgi", "Ana", "Luka", "Mariam", "David", "Tamar", "Levan", "Elene", "Saba", "Keti", "Irakli", "Anna", "Jonas", "Lea", "Marco", "Sofia", "Tom", "Emma", "Ali"];
const LAST = ["Smith", "Müller", "Rossi", "Kapanadze", "Novak", "Silva", "Jensen", "Kowalski", "Dubois", "Lomidze", "Garcia", "Yilmaz", "Berg", "Horvat", "Popescu"];
const COUNTRIES = [["DE", 0.22], ["GE", 0.18], ["US", 0.15], ["PL", 0.1], ["FR", 0.1], ["IT", 0.08], ["TR", 0.07], ["DK", 0.05], ["BR", 0.05]];
const customers = Array.from({ length: 900 }, (_, i) => ({
  id: 5001 + i, name: `${pick(FIRST)} ${pick(LAST)}`,
  plan: weighted([["free", 0.55], ["pro", 0.33], ["enterprise", 0.12]]), country: weighted(COUNTRIES),
}));

// Tickets
const TOPICS = [ // tags that go together, the team that handles them, and how often
  [["billing"], "billing", 0.18], [["billing", "refund"], "billing", 0.1], [["account"], "general", 0.12],
  [["login"], "tech", 0.12], [["login", "account"], "tech", 0.05], [["bug"], "tech", 0.16],
  [["feature_request"], "general", 0.1], [["bug", "mobile"], "tech", 0.07], [["shipping"], "general", 0.06],
  [[], "general", 0.04],
];
const CHANNELS = [["email", 0.5], ["chat", 0.35], ["phone", 0.15]];
const FIRST_REPLY = { chat: 0.4, email: 7, phone: 1.5 }; // median hours to the first public agent reply
const PLAN_SPEED = { enterprise: 0.45, pro: 0.8, free: 1.25 };
const PRIORITY = [["low", 0.25], ["normal", 0.5], ["high", 0.18], ["urgent", 0.07]];
const messyCase = (p) => { const r = rand(); return r < 0.85 ? p : r < 0.93 ? p[0].toUpperCase() + p.slice(1) : p.toUpperCase(); };
const COMMENTS = { 1: ["Very slow.", "Problem not solved."], 2: ["Took too long.", "Had to explain twice."], 3: ["OK.", "Fine in the end."], 4: ["Helpful, thanks.", "Good support."], 5: ["Excellent!", "Super fast, thank you."] };

const START = Date.UTC(2025, 0, 1), END = Date.UTC(2025, 6, 1), EXPORTED = Date.UTC(2025, 6, 1, 6);
const OUTAGE = [Date.UTC(2025, 2, 17), Date.UTC(2025, 2, 24)];
const tickets = [];
let num = 10001;
function addTicket(created, topic) {
  const [tags, team] = topic;
  const cust = pick(customers);
  const channel = weighted(CHANNELS);
  const priority = tags.includes("outage") ? weighted([["high", 0.5], ["urgent", 0.5]]) : weighted(PRIORITY);
  const status = created > END - 5 * 24 * HOUR ? weighted([["open", 0.6], ["pending", 0.25], ["solved", 0.15]])
    : weighted([["solved", 0.78], ["pending", 0.1], ["open", 0.12]]);
  const messages = [{ author: "customer", at: iso(created), public: true }];
  let agent = null, resolved = null, satisfaction = null;
  const answered = status !== "open" || rand() < 0.45;
  if (answered) {
    const pool = agentsFor(team, created);
    agent = pick(pool.length ? pool : agentsFor("general", created));
    let t = created + delay(FIRST_REPLY[channel] * PLAN_SPEED[cust.plan] * (priority === "urgent" ? 0.6 : 1)) * HOUR;
    if (rand() < 0.3) messages.push({ author: "agent", at: iso(created + (t - created) * rand()), public: false, agent_id: agent.id }); // a note before replying
    messages.push({ author: "agent", at: iso(t), public: true, agent_id: agent.id });
    for (let k = int(0, 3); k > 0; k--) {
      t += delay(5) * HOUR; messages.push({ author: "customer", at: iso(t), public: true });
      t += delay(4) * HOUR;
      if (rand() < 0.2) messages.push({ author: "agent", at: iso(t - 0.5 * HOUR), public: false, agent_id: agent.id });
      messages.push({ author: "agent", at: iso(t), public: true, agent_id: agent.id });
    }
    if (status === "solved") {
      resolved = t + delay(2) * HOUR;
      if (rand() < 0.42) {
        const fast = t - created < 24 * HOUR;
        const rating = Math.min(5, Math.max(1, Math.round((fast ? 4.3 : 3.4) + (rand() - 0.5) * 2.6 - (tags.includes("outage") ? 0.8 : 0))));
        satisfaction = { rating, comment: rand() < 0.6 ? pick(COMMENTS[rating]) : null };
      }
    }
  } else if (rand() < 0.5) {
    agent = pick(agentsFor(team, created)); // assigned, but nobody has replied yet
  }
  tickets.push({
    id: `T-${num++}`, created_at: iso(created), status, priority: messyCase(priority), channel,
    customer: { id: cust.id, name: cust.name, plan: cust.plan, country: cust.country },
    assignee: agent ? { agent_id: agent.id, name: agent.name } : null,
    tags: [...tags], messages: messages.filter((m) => Date.parse(m.at) < EXPORTED), satisfaction, resolved_at: resolved && resolved < EXPORTED ? iso(resolved) : null,
  });
  if (resolved && resolved >= EXPORTED) { const t = tickets.at(-1); t.status = "pending"; t.satisfaction = null; }
}
const times = [];
for (let d = START; d < END; d += 24 * HOUR) {
  const day = new Date(d).getUTCDay();
  const n = Math.round((day === 0 || day === 6 ? 9 : 19) * (0.8 + rand() * 0.4));
  for (let i = 0; i < n; i++) times.push([d + (6 + rand() * 14) * HOUR, null]);
  if (d >= OUTAGE[0] && d < OUTAGE[1]) for (let i = 0; i < (d - OUTAGE[0] < 3 * 24 * HOUR ? 22 : 6); i++) times.push([d + rand() * 24 * HOUR, [["outage", "bug"], "tech"]]);
  else if (rand() < 0.15) times.push([d + rand() * 24 * HOUR, [["outage"], "tech"]]);
}
times.sort((a, b) => a[0] - b[0]);
for (const [t, topic] of times) addTicket(t, topic ?? weighted(TOPICS.map(([tags, team, w]) => [[tags, team], w])));

// The export, in pages of 100; ~1.5% of tickets are repeated at page boundaries.
const out = [];
for (const t of tickets) {
  out.push(t);
  if (rand() < 0.015) out.push(t);
}
const dir = path.join(ROOT, "web/samples");
const head = { exported_at: iso(EXPORTED), page_size: 100 };
fs.writeFileSync(path.join(dir, "support_tickets.json"),
  `{"exported_at": ${JSON.stringify(head.exported_at)}, "page_size": ${head.page_size}, "tickets": [\n${out.map((t) => JSON.stringify(t)).join(",\n")}\n]}\n`);
fs.writeFileSync(path.join(dir, "support_agents.jsonl"),
  AGENTS.map((a) => JSON.stringify({ agent_id: a.id, name: a.name, team: a.team, hired_on: a.hired, active: a.active })).join("\n") + "\n");
console.log("tickets", tickets.length, "records in export", out.length, "agents", AGENTS.length,
  "size MB", (fs.statSync(path.join(dir, "support_tickets.json")).size / 1e6).toFixed(2));
