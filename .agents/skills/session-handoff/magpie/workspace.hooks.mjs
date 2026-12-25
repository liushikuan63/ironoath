import { win32 } from "node:path";

function insideWorkspace(cwd, root) {
  if (typeof cwd !== "string" || typeof root !== "string") return false;
  if (!/^[a-z]:[\\/]/i.test(root) || !win32.isAbsolute(cwd)) return false;
  const relative = win32.relative(win32.toNamespacedPath(root), win32.toNamespacedPath(cwd));
  return relative !== ".." && !relative.startsWith("..\\") && !win32.isAbsolute(relative);
}

// Run after magpie-chat-turn-limit. Its reservation excludes compact requests,
// prewarming and requests without a Codex thread/window. Keep its counters intact.
function currentWindow(body, ctx) {
  if (ctx.protocol !== "responses" || !["local", "magpie-key"].includes(ctx.origin)) return;
  if (!insideWorkspace(ctx.cwd, ctx.options?.workspace)) return;
  const marker = body?.__magpie_turn_limit;
  if (marker?.version !== 1 || !Number.isSafeInteger(marker.attempts) || marker.attempts < 1) return;
  if (!Number.isSafeInteger(marker.modelItems) || marker.modelItems < 0) return;

  return { attempts: marker.attempts, items: marker.modelItems };
}

export async function onRequest(body, ctx) {
  const window = currentWindow(body, ctx);
  // Only accept our own per-request value, never a client-supplied marker.
  if (window) return { ...body, __ironoath_window: window };
  if (body && Object.hasOwn(body, "__ironoath_window")) {
    const clean = { ...body };
    delete clean.__ironoath_window;
    return clean;
  }
}
