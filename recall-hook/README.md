# Recall Hook — Phase 1

A `UserPromptSubmit` hook that **automatically injects relevant past-conversation context** into every prompt you send to Claude Code. No API calls. No remote services. Runs locally over the JSONL conversation logs that Claude Code already saves to `~/.claude/projects/`.

This is the **push counterpart** to the pull-mode tools exposed by `claude-session-explorer`. Same data source, opposite mechanism:

| Tool | Mode | Trigger |
|---|---|---|
| `claude-session-explorer` MCP | **Pull** | Claude decides to call `search_sessions` |
| `recall-hook` | **Push** | Hook fires on every prompt, silently |

---

## What it does

When you type a prompt:

1. Extracts high-signal entities (filenames, ClassNames, vendor names, ticket IDs)
2. Searches all your past JSONL conversations via SQLite FTS5 (BM25 ranking)
3. Picks top 3 hits across **distinct past sessions**, excluding the current one
4. Classifies each as `<decision>`, `<file_action>`, or `<error_resolution>`
5. Prepends a typed `<recalled_from_history>` block to your prompt — for **this turn only**
6. Logs every fire/no-fire decision to a sidecar JSONL for later tuning

Sample injection:

```xml
<recalled_from_history count=3 source=local-fts5>
  <decision session=eb95af67 date=2026-05-24 project=my-app role=assistant>
    Decided to handle Stripe webhook idempotency by storing event.id in idempotency_keys
    table with a unique constraint, returning 200 on dupes. […]
  </decision>
  <file_action session=901df9c2 date=2026-05-12 project=my-app role=assistant
               file="src/webhooks/stripe.ts">
    Refactored stripe.ts to extract verifySignature into webhooks/utils.ts […]
  </file_action>
</recalled_from_history>
```

---

## Install

```bash
# 1. Clone (or use your existing claude-session-explorer clone)
git clone https://github.com/5s10r2/claude-session-explorer.git
cd claude-session-explorer/recall-hook

# 2. Bootstrap the index (one-shot; ~3s per 1000 sessions)
python3 bootstrap.py --verbose

# 3. Register the hook in ~/.claude/settings.json
#    Add this under "hooks":
```

```json
"UserPromptSubmit": [
  {
    "hooks": [
      {
        "type": "command",
        "command": "python3 \"/absolute/path/to/claude-session-explorer/recall-hook/inject-recall.py\""
      }
    ]
  }
]
```

That's it. The hook fires on every prompt, silently. No setup per project.

### Requirements

- Python 3.10+ (uses `int | None` syntax)
- macOS / Linux / Windows (anywhere Claude Code writes JSONL logs)
- ~30 MB disk per 20k indexed turns

---

## Configuration

All knobs live in `~/.claude/recall.config.json` (optional — defaults are sane). Copy [`recall.config.example.json`](recall.config.example.json) as a starting point.

| Key | Default | What it controls |
|---|---|---|
| `limits.top_k` | `3` | Max hits per recall block |
| `limits.max_inject_tokens` | `1500` | Hard cap on injected block size (~3% of 200K context) |
| `limits.min_entity_len` | `4` | Min token length to be a "recall key" |
| `vendor_allowlist` | stripe/openai/anthropic/… | Proper-noun tokens that always trigger entity extraction |
| `extra_stopwords` | `[]` | Add your own dead-end tokens |
| `skip_user_prefixes` | `<command-message>`, `<ide_opened_file>`, … | Skip indexing any user turn starting with these |
| `paths.projects_dir` | `~/.claude/projects` | Where to find JSONLs |
| `paths.index_db` | `~/.claude/local/recall-index.db` | SQLite FTS5 index location |
| `paths.decision_log` | `~/.claude/local/recall-decisions.jsonl` | Audit log location |

---

## Operating principles

These are the design rules — change them at your peril:

1. **Append-position injection.** The recalled block is prepended to the *new* user prompt via `UserPromptSubmit` — prior messages and the system prompt are never touched, so the cache prefix is not invalidated.
2. **Soft-fail always.** The hook wraps everything in `try/except`; any crash exits `0` so your prompt is never blocked.
3. **Read-only with respect to JSONL.** The corpus is never modified. The index is a derived view.
4. **Trigger-disciplined.** No entities → no injection. Generic chit-chat ("hey", "thanks") emits nothing. Decisions are logged.
5. **Visibility.** Every fire/no-fire decision is appended to the sidecar log with full reasoning. You can audit at any time.

---

## Privacy & security

> [!IMPORTANT]
> **The sidecar log contains your prompt text.**
> `~/.claude/local/recall-decisions.jsonl` stores the first 200 chars of every prompt you submit, the entities extracted from it (typically filenames, ClassNames, vendor names — *can include PII you typed*), and the session IDs of any past sessions it surfaced. This is your data and stays on your machine — but be aware of it before sharing logs for debugging.

> [!IMPORTANT]
> **The index contains your conversation text (truncated per turn).**
> The SQLite FTS5 database at `~/.claude/local/recall-index.db` contains text from every user prompt and assistant response in your JSONL corpus, truncated to `max_text_len_per_turn` (default 4000 chars) per turn. Treat it like you treat `~/.claude/projects/` — never commit it, never share it.

If you work with PII / customer data in your prompts, consider:
- Adding your sensitive vocabulary to `extra_stopwords` so it isn't used as a recall key
- Setting `paths.projects_dir` to a filtered subset
- Disabling the hook for sessions that touch sensitive data

---

## Tuning workflow

After a week of real use:

```bash
# How often does it fire?
jq '.injected' ~/.claude/local/recall-decisions.jsonl | sort | uniq -c

# What entities trigger the most no-hits?
jq -r 'select(.reason == "no-hits") | .entities[]' \
  ~/.claude/local/recall-decisions.jsonl | sort | uniq -c | sort -rn | head -20

# What prompts trigger huge entity lists (probably need better extraction)?
jq -r 'select(.entities | length > 10) | .prompt_excerpt' \
  ~/.claude/local/recall-decisions.jsonl
```

Common tuning moves:
- **Noise** (low-signal turns surfacing): add their leading token to `skip_user_prefixes`
- **False positives** (irrelevant recalls): add the offending term to `extra_stopwords`
- **Missed recalls**: add the missed proper noun to `vendor_allowlist`
- **Block too big**: lower `limits.max_inject_tokens` or `limits.max_body_chars_per_hit`

---

## Architecture

```
~/.claude/projects/**/*.jsonl
            │
            ▼  (incremental scan; tracks size+mtime per file)
 ┌──────────────────────┐
 │  recall/indexer.py   │  ──►  SQLite FTS5 (BM25, porter+unicode61)
 └──────────────────────┘
            │
            ▼
 ┌──────────────────────┐
 │  recall/query.py     │  entity extraction + ranked search
 └──────────────────────┘
            │
            ▼
 ┌──────────────────────┐    stdout (typed <recalled> block)
 │  inject-recall.py    │  ──────────────────────────────────►  Claude Code
 │ (UserPromptSubmit)   │
 └──────────────────────┘
            │
            ▼
 ~/.claude/local/recall-decisions.jsonl  (audit log)
```

**Latency budget:** sub-100ms end-to-end on a 1300-file / 20k-turn corpus. Index sync is incremental — only bytes appended since the last run are parsed. SQLite WAL mode keeps the DB writable while the hook reads.

---

## License

MIT (inherits from parent repo).
