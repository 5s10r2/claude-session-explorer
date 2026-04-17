# Contributing

Thanks for wanting to improve Claude Session Explorer!

## Quick Start

```bash
git clone https://github.com/5s10r2/claude-session-explorer.git
cd claude-session-explorer
npm install
npm run build
```

## Adding a New Tool

1. **Define types** in `src/types.ts` if needed
2. **Add logic** in the appropriate module (`src/search.ts` for search-based tools, `src/discovery.ts` for session discovery)
3. **Register the tool** in `src/index.ts` using `server.tool()`
4. **Record searches** via `recordSearch()` from `src/learnings.ts` so the self-learning system tracks it
5. **Build and test**: `npm run build`

### Tool Registration Pattern

```typescript
server.tool(
  "tool_name",
  "Short description for Claude to understand when to use this tool",
  {
    param: z.string().describe("What this param does"),
  },
  async ({ param }) => {
    // your logic here
    return {
      content: [{ type: "text" as const, text: "result" }],
    };
  },
);
```

## Architecture

```
src/
  index.ts       → MCP server entry, tool registration
  types.ts       → Shared TypeScript interfaces
  discovery.ts   → Session discovery (Code, Cowork, Dispatch, CLI)
  reader.ts      → JSONL streaming parser
  search.ts      → Search engine (TF-IDF, fuzzy, file search, error matching)
  cache.ts       → LRU cache with mtime-based auto-invalidation
  learnings.ts   → Self-learning: query log, frequency tracking
  stats.ts       → Health metrics and self-healing status
```

## Self-Learning System

The server learns from usage patterns:
- **Zero-result queries** are logged so the system can warn about dead-end searches
- **Search frequency** is tracked so common queries are prioritized
- Data is stored locally at `~/.claude-session-explorer/learnings.json`

## Self-Healing

- Corrupted JSONL lines are silently skipped
- Missing directories are gracefully handled (no crashes)
- Cache auto-invalidates when files change (mtime-based)
- The `get_stats` tool reports any errors encountered

## Pull Requests

- One feature per PR
- Run `npm run build` before submitting
- Update this doc if you change the architecture
