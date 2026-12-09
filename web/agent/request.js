// Builds every model request. The website's proxy (api/step.js) and the eval both call buildRequest, so the
// eval measures exactly what the site runs. Settings checked against the Claude API reference (Dec 2026).
import { SYSTEM_PROMPT } from "./prompt.js";
import { TOOLS } from "./tools.js";

export const MODEL = "claude-haiku-5-5";
export const EFFORT = "medium"; // Haiku 5.5's default; thinking is adaptive and on by default
export const MAX_TOKENS = 16000; // thinking counts as output; worst case about $0.008 per call
export const MAX_STEPS = 8; // model calls per question

// US$ per million tokens, Claude Haiku 5.5, prompts up to 100K tokens.
export const PRICES = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };

export function buildRequest(messages, { effort = EFFORT } = {}) {
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: SYSTEM_PROMPT,
    tools: TOOLS,
    tool_choice: { type: "auto" }, // a forced tool call would skip thinking
    output_config: { effort },
    cache_control: { type: "ephemeral" }, // caches the growing history; each step re-sends it
    messages,
    // No temperature/top_p/top_k: Haiku 5.5 rejects non-default values.
  };
}

export function addUsage(total, u = {}) {
  for (const k of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"])
    total[k] = (total[k] || 0) + (u[k] || 0);
  return total;
}

export const costOf = (u) => ((u.input_tokens || 0) * PRICES.input + (u.output_tokens || 0) * PRICES.output
  + (u.cache_read_input_tokens || 0) * PRICES.cacheRead + (u.cache_creation_input_tokens || 0) * PRICES.cacheWrite) / 1e6;
