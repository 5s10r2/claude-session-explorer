"""
Config loader for the recall hook.

Merges user overrides at ~/.claude/recall.config.json over hardcoded defaults.
Missing file or missing keys are fine — defaults fill the gaps. All other
modules import `CONFIG` from here.

Path values are expanded (~ resolved) and parent dirs are NOT created here —
that's the indexer's job, so a misconfigured path fails loud instead of
silently creating directories.
"""
import json
import os
from pathlib import Path

CONFIG_PATH = Path.home() / ".claude" / "recall.config.json"

DEFAULTS: dict = {
    "limits": {
        "top_k": 3,
        "max_inject_tokens": 1500,
        "max_text_len_per_turn": 4000,
        "max_body_chars_per_hit": 500,
        "min_entity_len": 4,
    },
    "paths": {
        "projects_dir":  "~/.claude/projects",
        "index_db":      "~/.claude/local/recall-index.db",
        "decision_log":  "~/.claude/local/recall-decisions.jsonl",
    },
    "vendor_allowlist": [
        "stripe", "openai", "anthropic", "supabase", "vercel", "render",
        "postgres", "postgresql", "redis", "mongodb", "kafka",
        "firebase", "github", "gitlab", "notion", "obsidian",
    ],
    "extra_stopwords": [],
    "skip_user_prefixes": [
        "<command-message>",
        "<command-name>",
        "<local-command-stdout>",
        "<ide_opened_file>",
    ],
    "ticket_prefixes": ["TICKET", "PR"],
}


def _deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _load() -> dict:
    user: dict = {}
    if CONFIG_PATH.exists():
        try:
            user = json.loads(CONFIG_PATH.read_text())
        except (json.JSONDecodeError, OSError):
            user = {}
    merged = _deep_merge(DEFAULTS, user)
    # Resolve ~ in path values
    for k, v in merged["paths"].items():
        merged["paths"][k] = str(Path(os.path.expanduser(v)))
    return merged


CONFIG = _load()
