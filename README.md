# Claude Session Explorer

An [MCP server](https://modelcontextprotocol.io/) for exploring your [Claude Code](https://docs.anthropic.com/en/docs/claude-code) conversation history. Search past sessions, find error solutions, trace file changes, and learn from previous work.

[![CI](https://github.com/5s10r2/claude-session-explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/5s10r2/claude-session-explorer/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![MCP](https://img.shields.io/badge/MCP-Protocol-blue)](https://modelcontextprotocol.io/)

## Table of Contents

- [Platform](#platform)
- [Why This Exists](#why-this-exists)
- [Install](#install)
- [Tools](#tools) — [list_sessions](#list_sessions) | [search_sessions](#search_sessions) | [read_session](#read_session) | [list_projects](#list_projects) | [search_by_file](#search_by_file) | [get_error_solutions](#get_error_solutions) | [search_plans](#search_plans) | [get_stats](#get_stats)
- [Recall Hook (push-mode companion)](#recall-hook-push-mode-companion)
- [Architecture](#architecture)
- [Development](#development)
- [Security](#security)
- [License](#license)

## Platform

| OS | Support |
|----|---------|
| **macOS** | Full support — Code desktop, Cowork, Dispatch, and CLI sessions |
| **Linux / Windows** | CLI sessions only (`~/.claude/projects/`). Desktop session paths are macOS-specific. |

## Why This Exists

Claude Code stores your conversations locally but gives you no way to search them. This server fills that gap — it reads your session history across **all session types** (Code desktop, Cowork, Dispatch agents, and CLI) and exposes 8 search tools that Claude can use to learn from your past work.

**What makes it different:**

- **Broad coverage** — searches Code, Cowork, Dispatch, and CLI sessions (not just one type)
- **Smart deduplication** — CLI sessions already covered by desktop sessions are automatically excluded
- **Self-learning** — tracks which searches return 0 results so it can warn you before repeating dead ends
- **Self-healing** — gracefully handles corrupted files, missing directories, and permission errors without crashing
- **TF-IDF scoring** — results ranked by relevance with fuzzy matching and time decay, not just substring matching

## Install

**One-liner** (recommended):

```bash
git clone https://github.com/5s10r2/claude-session-explorer.git
cd claude-session-explorer
bash setup.sh
```

**Manual setup:**

```bash
git clone https://github.com/5s10r2/claude-session-explorer.git
cd claude-session-explorer
npm install
npm run build
claude mcp add claude-session-explorer -- node $(pwd)/dist/index.js
```

### Client-specific setup

<details>
<summary><strong>VS Code (Claude Code extension)</strong></summary>

Add to `.vscode/mcp.json` in your workspace:

```json
{
  "servers": {
    "claude-session-explorer": {
      "command": "node",
      "args": ["/path/to/claude-session-explorer/dist/index.js"]
    }
  }
}
```

</details>

<details>
<summary><strong>Claude Desktop</strong></summary>

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "claude-session-explorer": {
      "command": "node",
      "args": ["/path/to/claude-session-explorer/dist/index.js"]
    }
  }
}
```

</details>

<details>
<summary><strong>Cursor</strong></summary>

Add to `.cursor/mcp.json` in your project root:

```json
{
  "mcpServers": {
    "claude-session-explorer": {
      "command": "node",
      "args": ["/path/to/claude-session-explorer/dist/index.js"]
    }
  }
}
```

</details>

<details>
<summary><strong>Windsurf</strong></summary>

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "claude-session-explorer": {
      "command": "node",
      "args": ["/path/to/claude-session-explorer/dist/index.js"]
    }
  }
}
```

</details>

Replace `/path/to/claude-session-explorer` with the actual clone path. Restart your client after adding the server.

## Tools

| Tool | Description |
|------|-------------|
| [`list_sessions`](#list_sessions) | Browse recent sessions by type |
| [`search_sessions`](#search_sessions) | Full-text search with TF-IDF scoring |
| [`read_session`](#read_session) | Read a conversation by session ID |
| [`list_projects`](#list_projects) | List all projects with session counts |
| [`search_by_file`](#search_by_file) | Find sessions that touched a file |
| [`get_error_solutions`](#get_error_solutions) | Find past error resolutions |
| [`search_plans`](#search_plans) | Search plan files for past approaches |
| [`get_stats`](#get_stats) | Health check and metrics |

---

### `list_sessions`

Browse recent Claude sessions across all types, sorted by date.

```
list_sessions(limit: 20, type?: "code" | "cowork" | "dispatch" | "cli-code")
```

```
1. **Fix auth bug** [code]
   ID: a1b2c3d4
   Project: my-app | Model: claude-sonnet-4-20250514
   Created: 2025-04-15T10:00:00Z | Last active: 2025-04-15T11:30:00Z
   Preview: The login flow is broken when...
```

### `search_sessions`

Full-text search with TF-IDF scoring, fuzzy matching, and time decay. Recent sessions are weighted higher.

```
search_sessions(query: "redis connection pool", limit: 10, type?: "code")
```

```
1. **Redis caching refactor** [code] (score: 4.72)
   ID: e5f6g7h8 | Project: api-server
   Last active: 2025-04-14T16:00:00Z
   > ...configured Redis connection pool with max 20 connections and 30s idle timeout...
```

If a query previously returned 0 results, the tool warns you before running it again.

### `read_session`

Read the full conversation of a specific session by ID (supports partial match).

```
read_session(session_id: "a1b2c3d4", limit: 50)
```

### `list_projects`

List all Claude projects/workspaces with session counts and types.

```
list_projects()
```

```
1. **my-app** — 12 session(s) [code, cli-code] — Last active: 2025-04-15T11:30:00Z
2. **api-server** — 8 session(s) [code, cowork] — Last active: 2025-04-14T16:00:00Z
```

### `search_by_file`

Find all sessions that touched a specific file (edits, reads, writes tracked via tool_use).

```
search_by_file(filepath: "src/auth.ts", limit: 15)
```

```
1. **Fix auth bug** (my-app)
   Tool: Edit | Session: a1b2c3d4
   Time: 2025-04-15T10:30:00Z
```

### `get_error_solutions`

Find how you resolved similar errors in the past.

```
get_error_solutions(error_pattern: "ECONNREFUSED", limit: 5)
```

```
1. **Redis connection fix** (api-server)
   Error: Error: connect ECONNREFUSED 127.0.0.1:6379...
   Solution context: The Redis server wasn't running. Started it with...
   Time: 2025-04-14T09:00:00Z
   Session: e5f6g7h8
```

### `search_plans`

Search Claude Code plan files (`~/.claude/projects/*/plans/*.md`) for past implementation approaches.

```
search_plans(query: "authentication", limit: 10)
```

```
1. **implement-oauth.md** (my-app)
   Modified: 2025-04-12T09:00:00Z
   Content preview: # OAuth2 Implementation Plan...
```

### `get_stats`

Health check showing session counts, cache status, search metrics, and self-healing status.

```
get_stats()
```

```
## Session Explorer Health

**Total Sessions:** 47
  - Code: 15
  - Cowork: 8
  - Dispatch: 4
  - CLI: 20

**Projects:** 6

**Cache:** 4 entries | Hit rate: 75.0%

**Searches:** 12 this session | 3 zero-result queries recorded

**Top searches:**
  - "auth" (5x)
  - "redis" (3x)

**Recent zero-result queries:**
  - "grpc setup" (2x)

**Self-healing:** All session sources healthy
```

## Recall Hook (push-mode companion)

The MCP tools above are **pull-mode** — Claude decides when to call `search_sessions`. The optional [`recall-hook/`](recall-hook/) subdirectory is the **push-mode** counterpart: a `UserPromptSubmit` hook that silently injects relevant past-conversation context into every prompt you send, using the same JSONL corpus.

| Tool | Mode | Trigger | Form |
|---|---|---|---|
| MCP server (this repo) | **Pull** | Claude calls `search_sessions` | Node/TypeScript |
| `recall-hook/` | **Push** | Hook fires on every prompt | Python 3.10+, standalone |

They are independent — install either, both, or neither. See [`recall-hook/README.md`](recall-hook/README.md) for setup, configuration, and privacy notes.

## Architecture

```
src/
  index.ts       → MCP server, tool registration (8 tools)
  types.ts       → Shared TypeScript interfaces
  discovery.ts   → Session discovery across 4 sources with dedup
  reader.ts      → JSONL streaming parser with error recovery
  search.ts      → TF-IDF search, fuzzy matching, file/error/plan search
  cache.ts       → LRU cache with mtime-based auto-invalidation
  learnings.ts   → Self-learning: zero-result tracking, frequency analysis
  stats.ts       → Health metrics and self-healing status
```

### Session Discovery

The server reads from 4 local sources:

| Type | Source | Sessions |
|------|--------|----------|
| `code` | `~/Library/Application Support/Claude/claude-code-sessions/` | Desktop Code sessions |
| `cowork` | `~/Library/Application Support/Claude/local-agent-mode-sessions/` | Cowork agent sessions |
| `dispatch` | Same as cowork, under `agent/` subdirectory | Dispatch agent sessions |
| `cli-code` | `~/.claude/projects/` | CLI-only sessions (deduped against desktop) |

All data stays local. Nothing is sent anywhere.

### Self-Learning

Stored at `~/.claude-session-explorer/learnings.json`:

- **Zero-result tracking**: Queries that returned nothing are logged. Next time the same query is run, the tool warns you before searching.
- **Frequency analysis**: Most-searched terms are tracked. The `get_stats` tool surfaces your top searches.

### Self-Healing

- **Corrupted JSONL**: Malformed lines are silently skipped — the rest of the conversation is still searchable.
- **Missing directories**: If a session source doesn't exist (e.g., no Cowork sessions), it's skipped gracefully.
- **Permission errors**: Unreadable files are excluded and reported in `get_stats`.
- **Cache staleness**: Session discovery cache expires after 60 seconds (TTL-based). New sessions are picked up automatically.

## Development

```bash
git clone https://github.com/5s10r2/claude-session-explorer.git
cd claude-session-explorer
npm install
npm run build       # compile TypeScript → dist/
npm test            # run tests (vitest)
npm run start:dev   # run directly via tsx (no build needed)
npm run type-check  # validate types without emitting
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add new tools.

## Security

All data stays local. The server is read-only — it never modifies your conversation history. See [SECURITY.md](SECURITY.md) for the full threat model and vulnerability reporting process.

## License

[MIT](LICENSE)
