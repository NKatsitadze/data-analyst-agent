// The agent loop, written by hand: ask the model, run the tools it asks for, send the results back, repeat until
// it calls final_answer or runs out of steps. Shared by the website and the eval.
//
// callModel(messages) must return a Claude API message ({content, stop_reason, usage}); the site sends it through
// api/step.js, the eval calls the API directly. Both build the request with request.js.
//
// The history is append-only: assistant turns go back exactly as received (thinking blocks included), and
// reminders are new text blocks after the tool results. Claude Haiku 5.5 checks that earlier history is unchanged.
import { firstMessage, MAX_HISTORY, REMIND_FINAL, REMIND_LAST_STEP } from "./prompt.js";
import { addUsage, costOf, MAX_STEPS } from "./request.js";
import { executeTool } from "./tools.js";
import { checkAnswer, checkGrounding } from "./verify.js";

function finalAnswer(input = {}) {
  return {
    answer: String(input.answer ?? ""),
    value: String(input.value ?? ""),
    answerable: input.answerable !== false,
    evidence_sql: Array.isArray(input.evidence_sql) ? input.evidence_sql.map(String) : [],
    follow_up: String(input.follow_up ?? "").trim(),
  };
}

// history: earlier turns of the chat, [{question, answer, sql, ok, offer, checked}] (see firstMessage in
// prompt.js). Each question is still its own fresh run; the history only adds a short summary to the first message.
export async function runAgent({ question, tables, db, callModel, history = [], maxSteps = MAX_STEPS, onEvent = () => {}, signal }) {
  const messages = [{ role: "user", content: firstMessage(question, tables, history) }];
  const usage = {};
  const log = []; // every tool call and its result, for the page and the eval traces
  // What the grounding check accepts numbers from: the question, this run's tool results, and earlier answers that
  // passed the check themselves (checked: every number in them came from a query). A number from an unchecked
  // earlier answer, or one worked out in the model's head, is still flagged.
  const head = firstMessage(question, tables);
  const sources = [head, ...history.slice(-MAX_HISTORY).filter((h) => h.ok && h.checked && h.answer).map((h) => h.answer)];
  let steps = 0;
  let reminded = false;

  const finish = (status, extra = {}) => {
    const result = { status, steps, usage, cost: costOf(usage), messages, log, head, ...extra };
    if (result.answer?.answerable) result.grounding = checkAnswer(result.answer, sources);
    // The suggested follow-up is shown to the user too, so it may not state a number no query produced. If it
    // does, it is dropped (kept in followUpDropped for the eval traces).
    if (result.answer?.follow_up && !checkGrounding(result.answer.follow_up, sources).ok) {
      result.followUpDropped = result.answer.follow_up;
      result.answer.follow_up = "";
    }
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
