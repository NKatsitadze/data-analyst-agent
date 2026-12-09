// One step of the agent: the page sends the conversation so far, this makes ONE model call and returns the
// reply. The tools run in the visitor's browser (where the data is); only this call needs the API key, which
// stays on the server (Vercel env var DATA_AGENT_ANTHROPIC_API_KEY). Nothing is logged or stored.
import Anthropic from "@anthropic-ai/sdk";
import { buildRequest } from "../agent/request.js";
import { guard, limiter } from "./_guard.js";
import { MAX_BODY, validateMessages } from "./_validate.js";

const isLimited = limiter(120); // ~15 questions per visitor per 10 minutes
const key = process.env.DATA_AGENT_ANTHROPIC_API_KEY;
const client = key ? new Anthropic({ apiKey: key, timeout: 50_000, maxRetries: 1 }) : null;

export default async function handler(req, res) {
  if (!guard(req, res, isLimited)) return;
  if (!client) return res.status(503).json({ error: "not configured" });
  const size = Number(req.headers["content-length"] || JSON.stringify(req.body ?? "").length);
  if (size > MAX_BODY) return res.status(413).json({ error: "conversation too long" });
  const problem = validateMessages(req.body?.messages);
  if (problem) return res.status(400).json({ error: problem });
  try {
    const m = await client.messages.create(buildRequest(req.body.messages));
    return res.status(200).json({ content: m.content, stop_reason: m.stop_reason, usage: m.usage });
  } catch (e) {
    if (e instanceof Anthropic.BadRequestError) return res.status(409).json({ error: "history rejected, please ask again" });
    if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "busy, try again in a minute" });
    const status = e instanceof Anthropic.APIError ? e.status : undefined;
    return res.status(502).json({ error: status ? `upstream ${status}` : "upstream unavailable" });
  }
}
