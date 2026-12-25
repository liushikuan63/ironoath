"""Estimate the current Codex window from local events without printing messages."""

import json
import os
from pathlib import Path
import sys
import time
from uuid import UUID


def window_status(path, thread_id, workspace):
    rounds = tools = items = compactions = 0
    previous_total = context = None
    before = path.stat()
    with path.open("rb") as stream:
        first = json.loads(stream.readline())
        meta = first["payload"]
        if first["type"] != "session_meta" or meta["id"] != thread_id:
            raise ValueError("thread mismatch")
        if not Path(meta["cwd"]).resolve().is_relative_to(workspace):
            raise ValueError("workspace mismatch")

        for line in stream:
            if not line.strip():
                continue
            record = json.loads(line)
            kind = record["type"]
            payload = record.get("payload") or {}
            event = payload.get("type", "")
            if kind == "compacted":
                compactions += 1
                rounds = tools = items = 0
                context = None
            elif kind == "response_item":
                call = event.endswith("_call")
                if call:
                    tools += 1
                if call or event in ("reasoning", "item_reference") or payload.get("role") == "assistant":
                    items += 1
            elif kind == "event_msg" and event == "token_count" and payload.get("info"):
                info = payload["info"]
                total = info["total_token_usage"]["total_tokens"]
                # Codex can repeat the previous cumulative usage without a new response.
                if type(total) is not int or total < 0:
                    raise ValueError("invalid usage")
                if total != previous_total and total > 0:
                    previous_total = total
                    rounds += 1
                    context = info["last_token_usage"]["total_tokens"]
                    if type(context) is not int or context <= 0:
                        raise ValueError("missing context size")

    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise BlockingIOError("rollout changed during read")
    return {
        "thread_id": thread_id,
        "compactions": compactions,
        "estimated_rounds": rounds,
        "tool_calls": tools,
        "model_items": items,
        "last_total_tokens": context,
        "checkpoint_due": context is None or rounds >= 78 or tools >= 78 or items >= 80 or context >= 180000,
    }


def main():
    try:
        thread_id = str(UUID(os.environ["CODEX_THREAD_ID"]))
        sessions = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
        path, = sessions.glob(f"*/*/*/rollout-*-{thread_id}.jsonl")
        workspace = Path(__file__).resolve().parents[4]
        try:
            result = window_status(path, thread_id, workspace)
        except (BlockingIOError, json.JSONDecodeError):
            # Let Codex finish flushing the current tool batch before retrying once.
            time.sleep(0.5)
            result = window_status(path, thread_id, workspace)
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as error:
        print(json.dumps({"status": "unknown", "reason": type(error).__name__, "checkpoint_due": True}))
        return 2
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
