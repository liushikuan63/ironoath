"""Archive one verified Desktop predecessor from its successor, using the Codex CLI."""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from uuid import UUID

from window_status import window_status


def thread(db, thread_id):
    row = db.execute(
        "SELECT rollout_path, archived, cwd, originator, model_provider FROM threads WHERE id = ?",
        (thread_id,),
    ).fetchone()
    if row is None or row["originator"] != "Codex Desktop":
        raise ValueError("Desktop thread not found")
    return row


def active_status(row, thread_id, workspace, home):
    path = Path(row["rollout_path"]).resolve(strict=True)
    if not path.is_relative_to(home / "sessions") or not path.name.endswith(f"-{thread_id}.jsonl"):
        raise ValueError("unexpected rollout path")
    status = window_status(path, thread_id, workspace, home)
    if not status["root_thread"] or not status["model"] or not status["effort"]:
        raise ValueError("missing root or model evidence")
    return status


def finish(db, home, workspace, receipt_path, apply):
    receipt = json.loads(receipt_path.read_text(encoding="utf-8-sig"))
    old = str(UUID(receipt["oldThreadId"]))
    new = str(UUID(receipt["newThreadId"]))
    if new != os.environ["CODEX_THREAD_ID"] or old == new:
        raise ValueError("run only in the named successor")
    previous = thread(db, old)
    current = thread(db, new)
    if current["archived"] or previous["model_provider"] != current["model_provider"]:
        raise ValueError("successor unavailable or provider changed")
    for row in (previous, current):
        if not Path(row["cwd"]).resolve().is_relative_to(workspace):
            raise ValueError("different project")
    linked = db.execute("SELECT instr(first_user_message, ?) FROM threads WHERE id = ?", (old, new))
    if not linked.fetchone()[0]:
        raise ValueError("successor opening message does not identify this predecessor")
    if previous["archived"]:
        return "already_archived"

    proof = receipt["newThreadReadback"]
    if not Path(proof["path"]).samefile(current["rollout_path"]):
        raise ValueError("wrong successor rollout")
    target = active_status(current, new, workspace, home)
    if not target["turn_id"] or target["turn_id"] != receipt["nativeTurnId"]:
        raise ValueError("successor turn changed")
    verifier = home / "skills/local-chat-continuation/scripts/verify_desktop_handoff.py"
    subprocess.run([sys.executable, "-B", "-X", "utf8", str(verifier), "--receipt", str(receipt_path)],
                   check=True, timeout=30)

    source = active_status(previous, old, workspace, home)
    if (source["model"], source["effort"]) != (target["model"], target["effort"]):
        raise ValueError("model or reasoning effort changed")
    if source["turn_id"] != receipt["oldTurnId"] or not source["last_user_id"] or source["last_user_id"] != receipt["oldLastUserId"]:
        raise ValueError("predecessor turn or latest user instruction changed")
    if not source["turn_finished"]:
        return "waiting_for_predecessor"
    if not apply:
        return "ready"

    # A timeout or nonzero exit can race with successful archival. Always read back by ID.
    try:
        subprocess.run(["codex.exe", "archive", old], check=True, timeout=30)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        if not thread(db, old)["archived"]:
            raise
    if not thread(db, old)["archived"] or thread(db, new)["archived"]:
        raise ValueError("archive readback failed")
    return "archived"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt", type=Path, required=True)
    parser.add_argument("--archive", action="store_true", help="apply after verifying both threads")
    args = parser.parse_args()
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
    workspace = Path(__file__).resolve().parents[4]
    uri = (home / "state_5.sqlite").as_uri() + "?mode=ro"
    try:
        with closing(sqlite3.connect(uri, uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            status = finish(db, home, workspace, args.receipt, args.archive)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, sqlite3.Error, subprocess.SubprocessError) as exc:
        print(json.dumps({"status": "unverified", "reason": str(exc)}))
        return 2
    print(json.dumps({"status": status}))
    return 3 if status == "waiting_for_predecessor" else 0


if __name__ == "__main__":
    sys.exit(main())
