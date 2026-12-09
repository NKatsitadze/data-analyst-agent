// The agent loop, written by hand: ask the model, run the tools it asks for, send the results back, repeat until
// it calls final_answer or runs out of steps. Shared by the website and the eval.
//
// callModel(messages) must return a Claude API message ({content, stop_reason, usage}); the site sends it through
// api/step.js, the eval calls the API directly. Both build the request with request.js.
//
// The history is append-only: assistant turns go back exactly as received (thinking blocks included), and
// reminders are new text blocks after the tool results. Claude Haiku 5.5 checks that earlier history is unchanged.
import { firstMessage, REMIND_FINAL, REMIND_LAST_STEP } from "./prompt.js";
import { addUsage, costOf, MAX_STEPS } from "./request.js";
import { executeTool } from "./tools.js";
import { checkAnswer } from "./verify.js";

function finalAnswer(input = {}) {
  return {
    answer: String(input.answer ?? ""),
    value: String(input.value ?? ""),
    answerable: input.answerable !== false,
    evidence_sql: Array.isArray(input.evidence_sql) ? input.evidence_sql.map(String) : [],
  };
}

export async function runAgent({ question, tables, db, callModel, maxSteps = MAX_STEPS, onEvent = () => {}, signal }) {
  const messages = [{ role: "user", content: firstMessage(question, tables) }];
  const usage = {};
  const log = []; // every tool call and its result, for the page and the eval traces
  const sources = [messages[0].content]; // everything the model saw, for the grounding check
  let steps = 0;
  let reminded = false;

  const finish = (status, extra = {}) => {
    const result = { status, steps, usage, cost: costOf(usage), messages, log, ...extra };
    if (result.answer?.answerable) result.grounding = checkAnswer(result.answer, sources);
    onEvent({ type: "done", result });
    return result;
  };

  while (steps < maxSteps) {
    if (signal?.aborted) return finish("stopped");
    steps++;
    onEvent({ type: "step", step: steps });
    let msg;
    try {
      msg = await callModel(messages);
    } catch (e) {
      return signal?.aborted ? finish("stopped") : finish("error", { error: String(e?.message ?? e) });
    }
    addUsage(usage, msg.usage);
    messages.push({ role: "assistant", content: msg.content });
    onEvent({ type: "model", step: steps, message: msg });

    if (msg.stop_reason === "refusal") return finish("refusal");
    if (msg.stop_reason === "max_tokens") return finish("max_tokens");

    const calls = msg.content.filter((b) => b.type === "tool_use");
    const final = calls.find((c) => c.name === "final_answer");
    if (final) return finish("answered", { answer: finalAnswer(final.input) });

    if (!calls.length) {
      if (reminded || steps >= maxSteps) return finish("no_answer");
      reminded = true;
      messages.push({ role: "user", content: [{ type: "text", text: REMIND_FINAL }] });
      continue;
    }

    // All results of one turn go back together, in one user message, in the order the model asked.
    const results = [];
    for (const call of calls) {
      if (signal?.aborted) return finish("stopped");
      const r = await executeTool(call.name, call.input, { db, tables });
      log.push({ step: steps, id: call.id, name: call.name, input: call.input, content: r.content, isError: r.isError, artifact: r.artifact });
      sources.push(r.content);
      onEvent({ type: "tool", step: steps, call, result: r });
      results.push({ type: "tool_result", tool_use_id: call.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
    }
    if (steps === maxSteps - 1) results.push({ type: "text", text: REMIND_LAST_STEP });
    messages.push({ role: "user", content: results });
  }
  return finish("step_limit");
}
