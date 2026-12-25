"""Read the current Codex window and thread counters without printing messages."""

import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
from contextlib import closing
from uuid import UUID


def magpie_attempts(thread_id, window, directory):
    """Read the optional v1 parent and additional child counters for this window."""
    try:
        plugins = json.loads((directory / "plugins.json").read_bytes())["plugins"]
        entry, = [item for item in plugins if "magpie-chat-turn-limit" in item["spec"]]
        options = entry["options"]
        if options.get("off"):
            return None
        state = Path(options["stateDirectory"])
        if not state.is_absolute():
            return None

        def counter(folder, key):
            encoded = json.dumps(key, separators=(",", ":")).encode()
            name = hashlib.sha256(encoded).hexdigest() + ".json"
            record = json.loads((folder / name).read_bytes())
            attempts = record["attempts"]
            if record["version"] != 1 or type(attempts) is not int or attempts < 0:
                raise ValueError("invalid counter")
            return record

        # The sessions file contains *only* child attempts. The parent uses a window key.
        session = ["", thread_id]
        children = counter(state / "sessions", session)
        if children["window"] == window:
            parent = counter(state, [*session, f"{thread_id}:{window}"])
            return parent["attempts"] + children["attempts"]
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        return None
    return None


def snapshot(path):
    # Pin the append-only prefix. A parallel tool may append a partial record while we read.
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        remaining = before.st_size
        while remaining:
            line = stream.readline(remaining)
            if not line:
                raise BlockingIOError("rollout truncated during read")
            remaining -= len(line)
            if line.strip():
                yield json.loads(line)
        after = path.stat()
        if not os.path.samestat(before, after) or after.st_size < before.st_size:
            raise BlockingIOError("rollout replaced during read")


def cumulative_tokens(info):
    total = info["total_token_usage"]["total_tokens"]
    if type(total) is not int or total < 0:
        raise ValueError("invalid usage")
    return total


def is_root(meta, codex_dir):
    source = meta.get("source")
    if isinstance(source, dict) and "subagent" in source:
        return False
    if meta.get("session_id"):
        return meta["session_id"] == meta["id"]
    # Some older rollouts lack both the source and the root session ID.
    if codex_dir and (codex_dir / "state_5.sqlite").exists():
        try:
            uri = (codex_dir / "state_5.sqlite").as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=1)) as db:
                edge = db.execute("SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=?", (meta["id"],))
                return edge.fetchone() is None
        except sqlite3.Error:
            return False
    return True


def child_rounds(codex_dir, thread_id):
    """Count only responses belonging to this root's subagents, across compactions."""
    database = codex_dir / "state_5.sqlite"
    query = """
        WITH RECURSIVE tree(id) AS (
            SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id = ?
            UNION
            SELECT child_thread_id FROM thread_spawn_edges JOIN tree ON parent_thread_id = tree.id
        )
        SELECT tree.id, threads.rollout_path FROM tree LEFT JOIN threads ON threads.id = tree.id
    """
    try:
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
            paths = db.execute(query, (thread_id,)).fetchall()
    except sqlite3.Error:
        return None, True

    responses = set()
    legacy_rounds = 0
    incomplete = False
    for child_id, filename in paths:
        previous = None
        fallback = 0
        native = False
        try:
            path = Path(filename).resolve()
            if not path.is_relative_to(codex_dir) or not path.name.endswith(f"-{child_id}.jsonl"):
                raise ValueError("child path mismatch")
            records = snapshot(path)
            first = next(records, {})
            meta = first["payload"]
            if first["type"] != "session_meta" or meta["id"] != child_id or meta["session_id"] != thread_id:
                raise ValueError("child identity mismatch")
            for record in records:
                usage = record.get("payload") or {}
                if record["type"] == "token_usage_record":
                    if usage["thread_id"] == child_id and usage["session_id"] == thread_id and usage.get("response_id"):
                        responses.add(usage["response_id"])
                        native = True
                elif record["type"] == "event_msg" and usage.get("type") == "token_count" and usage.get("info"):
                    total = cumulative_tokens(usage["info"])
                    if total > 0 and total != previous:
                        previous = total
                        fallback += 1
        except (OSError, KeyError, ValueError, TypeError, AttributeError):
            # A new child may still be starting. Keep the other children's confirmed counts.
            incomplete = True
        if not native:
            legacy_rounds += fallback
    return len(responses) + legacy_rounds, incomplete


def in_workspace(cwd, workspace):
    directory = Path(cwd).resolve()
    if directory.is_relative_to(workspace):
        return True
    # Desktop can store an extended Windows path in SQLite and a drive path in the rollout.
    return os.name == "nt" and any(
        parent.exists() and workspace.samefile(parent) for parent in (directory, *directory.parents)
    )


def window_status(path, thread_id, workspace, codex_dir=None):
    rounds = tools = items = compactions = 0
    thread_rounds = thread_tools = 0
    previous_total = context = None
    records = snapshot(path)
    first = next(records, {})
    meta = first["payload"]
    if first["type"] != "session_meta" or meta["id"] != thread_id:
        raise ValueError("thread mismatch")
    if not in_workspace(meta["cwd"], workspace):
        raise ValueError("workspace mismatch")
    model = effort = turn_id = last_user_id = None
    turn_finished = False
    failures = 0
    responses = set()
    window = 0
    for record in records:
        kind = record["type"]
        payload = record.get("payload") or {}
        event = payload.get("type", "")
        if kind == "turn_context":
            model = payload.get("model")
            effort = payload.get("effort")
        elif kind == "event_msg" and event == "task_started":
            turn_id = payload.get("turn_id")
            turn_finished = False
        elif kind == "event_msg" and event == "item_completed":
            item = payload.get("item") or {}
            if item.get("type") == "UserMessage":
                last_user_id = item.get("id")
                turn_finished = False
        elif kind == "token_usage_record" and payload.get("thread_id") == thread_id:
            if payload.get("response_id"):
                responses.add(payload["response_id"])
        elif kind == "compacted":
            compactions += 1
            failures = 0
            window = payload.get("window_number", compactions)
            rounds = tools = items = 0
            context = None
        elif kind == "response_item":
            call = event.endswith("_call")
            if call:
                tools += 1
                thread_tools += 1
            if call or event in ("reasoning", "item_reference") or payload.get("role") == "assistant":
                items += 1
        elif kind == "event_msg" and event == "task_complete":
            error = payload.get("error")
            turn_finished = bool(turn_id and payload.get("turn_id") == turn_id and not error)
            message = error.get("message") if isinstance(error, dict) else error
            if isinstance(message, str) and "error running remote compact task" in message.lower():
                failures += 1
            else:
                failures = 0
        elif kind == "event_msg" and event == "token_count" and payload.get("info"):
            info = payload["info"]
            total = cumulative_tokens(info)
            # Codex can repeat the previous cumulative usage without a new response.
            if total != previous_total and total > 0:
                previous_total = total
                rounds += 1
                thread_rounds += 1
                context = info["last_token_usage"]["total_tokens"]
                if type(context) is not int or context <= 0:
                    raise ValueError("missing context size")

    root = is_root(meta, codex_dir)
    provider = meta.get("model_provider")
    route = (model or "").partition("/")[0]
    # This workspace's Magpie automatic group can select Pirten without revealing that in the rollout.
    limited = provider == "pirten" or route == "pirten" or (provider == "magpie" and route in {"auto", "group"})
    if responses:
        thread_rounds = len(responses)
    shared = children = None
    incomplete = False
    if root and limited:
        if provider == "magpie":
            shared = magpie_attempts(thread_id, window, Path.home() / ".config" / "magpie")
        if codex_dir:
            children, incomplete = child_rounds(codex_dir, thread_id)
    # Windows and thread totals overlap. Never add them or interpret a reset as a new allowance.
    estimate = max(thread_rounds + (children or 0), shared or 0)
    rotate = compactions >= 5 or failures >= 2 or thread_rounds >= 78 or thread_tools >= 78
    if limited and estimate >= 60:
        rotate = True
    checkpoint = rotate or compactions >= 4 or failures > 0 or items >= 80 or context is None or context >= 180000
    return {
        "thread_id": thread_id,
        "turn_id": turn_id,
        "last_user_id": last_user_id,
        "turn_finished": turn_finished,
        "root_thread": root,
        "model": model,
        "effort": effort,
        "thread_rounds": thread_rounds,
        "thread_tool_calls": thread_tools,
        "child_rounds": children,
        "child_count_incomplete": incomplete,
        "shared_window_attempts": shared,
        "compactions": compactions,
        "consecutive_compaction_failures": failures,
        "estimated_rounds": rounds,
        "tool_calls": tools,
        "model_items": items,
        "last_total_tokens": context,
        "checkpoint_due": checkpoint or incomplete,
        "handoff_due": root and rotate,
    }


def main():
    try:
        thread_id = str(UUID(os.environ["CODEX_THREAD_ID"]))
        codex_dir = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
        sessions = codex_dir / "sessions"
        path, = sessions.glob(f"*/*/*/rollout-*-{thread_id}.jsonl")
        workspace = Path(__file__).resolve().parents[4]
        try:
            result = window_status(path, thread_id, workspace, codex_dir)
        except (BlockingIOError, json.JSONDecodeError):
            result = None
        if result is None or result["child_count_incomplete"]:
            # Let Codex finish flushing the current tool batch before retrying once.
            time.sleep(0.5)
            result = window_status(path, thread_id, workspace, codex_dir)
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as error:
        print(json.dumps({"status": "unknown", "reason": type(error).__name__, "checkpoint_due": True}))
        return 2
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
