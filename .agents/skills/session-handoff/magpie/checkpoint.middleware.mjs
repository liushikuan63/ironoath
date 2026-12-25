export const events = ["response.completed"];
// Match magpie-chat-turn-limit's signal even for a thread that started before
// this workspace supplied model_auto_compact_token_limit.
const COMPACT_SIGNAL = 1000000000;

export function onRequest(body, ctx) {
  if (!body || typeof body !== "object" || !("__ironoath_window" in body)) return;
  const clean = { ...body };
  ctx.state.window = clean.__ironoath_window;
  delete clean.__ironoath_window;
  return clean;
}

function modelItem(item) {
  return item?.role === "assistant" || item?.type === "reasoning" ||
    item?.type === "item_reference" || (typeof item?.type === "string" && item.type.endsWith("_call"));
}

function checkpoint(response, ctx) {
  const window = ctx.state.window;
  if (!window || ctx.protocol !== "responses" || response?.status !== "completed" || response.error) return;
  if (!Number.isSafeInteger(window.attempts) || !Number.isSafeInteger(window.items)) return;
  const count = Array.isArray(response.output) ? response.output.filter(modelItem).length : 0;
  if (window.attempts < 78 && window.items + count < 80) return;

  // Preserve the real input/output counts and any larger existing signal.
  const usage = response.usage;
  if (!Number.isSafeInteger(usage?.total_tokens) || usage.total_tokens >= COMPACT_SIGNAL) return;
  return { ...response, usage: { ...usage, total_tokens: COMPACT_SIGNAL } };
}

export function onEvent(event, ctx) {
  if (event?.type !== "response.completed") return;
  const response = checkpoint(event.response, ctx);
  if (response) return { ...event, response };
}

export function onResponse(body, ctx) {
  if (ctx.status >= 200 && ctx.status < 300) return checkpoint(body, ctx);
}
