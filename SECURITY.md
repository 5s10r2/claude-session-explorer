# Security Policy

## Threat Model

Claude Session Explorer is a **local, read-only** MCP server. It reads Claude conversation history stored on your machine and returns search results. It does not:

- Send data to any remote server or third-party service
- Write to or modify your conversation history files
- Execute arbitrary code from conversation content
- Access files outside of known Claude session directories
- Require any authentication credentials or API keys

### Data access scope

The server reads from these local directories:

| Directory | Purpose |
|-----------|---------|
| `~/Library/Application Support/Claude/claude-code-sessions/` | Code desktop sessions (macOS) |
| `~/Library/Application Support/Claude/local-agent-mode-sessions/` | Cowork/Dispatch sessions (macOS) |
| `~/.claude/projects/` | CLI sessions and plan files |
| `~/.claude-session-explorer/learnings.json` | Self-learning data (search patterns) |

The `learnings.json` file is the **only file the server writes to**. It stores search frequency data and zero-result query tracking. No conversation content is written.

### Trust boundaries

- **Conversation content is untrusted.** The server parses JSONL files that may contain arbitrary user/assistant text. All content is treated as data, never executed. Malformed lines are silently skipped.
- **File system access is scoped.** The server only reads from hardcoded session directories. It does not follow symlinks outside these directories or accept user-provided paths (except for `search_by_file`, which matches against paths already present in conversation history).
- **MCP transport is local.** The server communicates via stdio — no network sockets are opened.

## Supported Versions

| Version | Supported |
|---------|-----------|
| 1.x     | Yes       |

## Reporting a Vulnerability

If you discover a security issue, please report it responsibly:

1. **Do not open a public issue.** Email the maintainer directly.
2. **Contact:** Open a private security advisory at [github.com/5s10r2/claude-session-explorer/security/advisories](https://github.com/5s10r2/claude-session-explorer/security/advisories)
3. **Response time:** You can expect an initial response within 72 hours.
4. **Disclosure:** We follow coordinated disclosure. Fixes will be released before public disclosure.

## Security Best Practices for Users

- Keep Node.js updated (>= 20 recommended)
- Run the server from a trusted clone of this repository
- Review changes before pulling updates (`git diff` before `git pull`)
- The server runs with your user permissions — it can read anything you can read
