#!/usr/bin/env python3
"""
UserPromptSubmit hook: persistent memory injection (Phase 1).

Flow:
  1. Read hook input from stdin (prompt, session_id, cwd, ...).
  2. Run incremental index sync (cheap — only files modified since last run).
  3. Extract entities from the prompt (regex; deterministic).
  4. If no entities → log skip and exit 0.
  5. FTS5 search, dedupe to one hit per past session, exclude current session.
  6. Bucket hits as decision / file_action / error_resolution and format as
     a typed <recalled_from_history> block.
  7. Cap injection at max_inject_tokens (rough char/4 estimate).
  8. Print block to stdout (Claude Code injects it as additional context for
     this turn only).
  9. Append fire/no-fire decision to the decision log.

Read-only with respect to the JSONL corpus. Never modifies a prior message
or the system prompt.
"""
import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path

HOOK_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(HOOK_DIR))

from recall.config import CONFIG       # noqa: E402
from recall.indexer import sync_all    # noqa: E402
from recall.query import extract_entities, search  # noqa: E402

LOG_PATH           = Path(CONFIG["paths"]["decision_log"])
MAX_INJECT_TOKENS  = CONFIG["limits"]["max_inject_tokens"]
TOP_K              = CONFIG["limits"]["top_k"]
MAX_BODY_CHARS     = CONFIG["limits"]["max_body_chars_per_hit"]

# Heuristic patterns to bucket recalled turns into typed blocks
RE_DECISION = re.compile(r"\b(decided|decision|chose|going with|let's use|will use|approved)\b", re.I)
RE_ERROR    = re.compile(r"\b(error|failed|exception|broke|crashed|timeout|fix(?:ed)?|bug)\b", re.I)
RE_FILE     = re.compile(r"(?:[\w\-./]+/)+[\w\-]+\.[a-z]{1,4}\b")


def read_input() -> dict:
    try:
        return json.loads(sys.stdin.read() or "{}")
    except Exception:
        return {}


def log_decision(payload: dict) -> None:
    """Append-only sidecar log. Never raises."""
    try:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with LOG_PATH.open("a") as f:
            f.write(json.dumps(payload, separators=(",", ":")) + "\n")
    except Exception:
        pass


def classify(text: str) -> tuple[str, dict]:
    """Return (block_type, extras) for typed formatting."""
    if RE_ERROR.search(text):
        err = ""
        m = re.search(r"`([^`]{4,80})`|\"([^\"]{4,80})\"", text)
        if m:
            err = (m.group(1) or m.group(2) or "").strip()
        return "error_resolution", {"error": err}
    files = RE_FILE.findall(text)
    if files:
        return "file_action", {"file": files[0]}
    if RE_DECISION.search(text):
        return "decision", {}
    return "decision", {}


def _neutralize_tags(s: str) -> str:
    """Replace < and > so recalled bodies can't close the wrapping block early
    or inject fake attributes (e.g. a recalled turn containing the literal
    string '</recalled_from_history>')."""
    return s.replace("<", "‹").replace(">", "›")


def format_block(hits: list[dict]) -> str:
    """Render top-k hits as a typed <recalled_from_history> block."""
    inner_lines: list[str] = []
    for h in hits:
        block_type, extras = classify(h["text"])
        sid_short = (h["session_id"] or "")[:8]
        date = (h["ts"] or "")[:10]
        attrs = [
            f"session={sid_short}",
            f"date={date}",
            f'project={_neutralize_tags(str(h["project"]))}',
            f'role={_neutralize_tags(str(h["role"]))}',
        ]
        for k, v in extras.items():
            if v:
                safe = _neutralize_tags(str(v).replace('"', "'"))
                attrs.append(f'{k}="{safe}"')
        body = re.sub(r"\s+", " ", h["text"]).strip()
        if len(body) > MAX_BODY_CHARS:
            body = body[:MAX_BODY_CHARS].rstrip() + " […]"
        body = _neutralize_tags(body)
        inner_lines.append(f"  <{block_type} {' '.join(attrs)}>")
        inner_lines.append(f"    {body}")
        inner_lines.append(f"  </{block_type}>")
    inner = "\n".join(inner_lines)
    return (
        f"<recalled_from_history count={len(hits)} source=local-fts5>\n"
        f"{inner}\n"
        f"</recalled_from_history>"
    )


def enforce_token_budget(hits: list[dict]) -> list[dict]:
    """Drop lowest-ranked hits until rendered block fits max_inject_tokens."""
    while hits:
        block = format_block(hits)
        if len(block) // 4 <= MAX_INJECT_TOKENS:
            return hits
        hits = hits[:-1]
    return []


def main() -> int:
    t0 = time.time()
    hook_input = read_input()
    prompt = (hook_input.get("prompt") or "").strip()
    session_id = hook_input.get("session_id") or hook_input.get("sessionId") or ""
    cwd = hook_input.get("cwd") or os.getcwd()

    base_log = {
        "ts": datetime.now().isoformat(timespec="seconds"),
        "session": session_id[:8],
        "cwd": cwd,
        "prompt_excerpt": prompt[:200],
    }

    if not prompt:
        log_decision({**base_log, "injected": False, "reason": "empty-prompt"})
        return 0

    try:
        ts_sync = time.time()
        sync_all(quiet=True)
        sync_ms = int((time.time() - ts_sync) * 1000)
    except Exception as e:
        sync_ms = -1
        log_decision({**base_log, "injected": False, "reason": f"sync-failed:{e!s}"[:200]})

    entities = extract_entities(prompt)
    if not entities:
        log_decision({
            **base_log,
            "injected": False,
            "reason": "no-entities",
            "sync_ms": sync_ms,
            "total_ms": int((time.time() - t0) * 1000),
        })
        return 0

    try:
        hits = search(entities, limit=TOP_K, exclude_session=session_id)
    except Exception as e:
        log_decision({**base_log, "injected": False, "reason": f"search-failed:{e!s}"[:200]})
        return 0

    if not hits:
        log_decision({
            **base_log,
            "injected": False,
            "reason": "no-hits",
            "entities": entities[:10],
            "sync_ms": sync_ms,
            "total_ms": int((time.time() - t0) * 1000),
        })
        return 0

    hits = enforce_token_budget(hits)
    if not hits:
        log_decision({**base_log, "injected": False, "reason": "budget-zero"})
        return 0

    block = format_block(hits)
    sys.stdout.write(block + "\n")
    sys.stdout.flush()

    log_decision({
        **base_log,
        "injected": True,
        "count": len(hits),
        "entities": entities[:10],
        "sessions": [h["session_id"][:8] for h in hits],
        "projects": [h["project"] for h in hits],
        "sync_ms": sync_ms,
        "total_ms": int((time.time() - t0) * 1000),
        "chars": len(block),
    })
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        # Never block the user's prompt on a hook failure
        log_decision({
            "ts": datetime.now().isoformat(timespec="seconds"),
            "injected": False,
            "reason": f"hook-crashed:{e!s}"[:300],
        })
        sys.exit(0)
