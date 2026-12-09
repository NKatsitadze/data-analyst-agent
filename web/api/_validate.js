// Checks that a conversation sent by the page has the shape our agent loop produces, so the proxy can't be used
// as a general chatbot on our API key: free text only in the first message (the question, capped), and later
// user turns only tool results plus our own fixed reminder texts. The API itself checks the rest (tool ids,
// thinking-block signatures).
import { MAX_FIRST_MESSAGE, REMINDERS } from "../agent/prompt.js";
import { MAX_STEPS } from "../agent/request.js";
import { TOOL_NAMES } from "../agent/tools.js";

export const MAX_BODY = 200_000; // characters of JSON
const MAX_RESULT = 10_100; // a tool result (tools.js caps them at 10,000 plus a short note)
const ASSISTANT_BLOCKS = new Set(["text", "thinking", "redacted_thinking", "tool_use"]);

export function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1) return "messages missing";
  if (messages.length > 2 * MAX_STEPS - 1) return "too many steps";
  if (messages.length % 2 !== 1) return "must end with a user message";
  const first = messages[0];
  if (first?.role !== "user" || typeof first.content !== "string") return "first message must be the question";
  if (!first.content.trim() || first.content.length > MAX_FIRST_MESSAGE) return "question too long";
  for (let i = 1; i < messages.length; i++) {
    const m = messages[i];
    const role = i % 2 ? "assistant" : "user";
    if (m?.role !== role || !Array.isArray(m.content) || !m.content.length) return `message ${i} has the wrong shape`;
    if (Object.keys(m).some((k) => k !== "role" && k !== "content")) return `message ${i} has extra fields`;
    for (const b of m.content) {
      if (role === "assistant") {
        if (!ASSISTANT_BLOCKS.has(b?.type)) return `message ${i}: unexpected block`;
        if (b.type === "tool_use" && !TOOL_NAMES.includes(b.name)) return `message ${i}: unknown tool`;
      } else if (b?.type === "tool_result") {
        if (typeof b.tool_use_id !== "string" || typeof b.content !== "string" || b.content.length > MAX_RESULT) return `message ${i}: bad tool result`;
        if (Object.keys(b).some((k) => !["type", "tool_use_id", "content", "is_error"].includes(k))) return `message ${i}: bad tool result`;
      } else if (!(b?.type === "text" && REMINDERS.includes(b.text) && Object.keys(b).length === 2)) {
        return `message ${i}: only tool results allowed`;
      }
    }
  }
  return null;
}
