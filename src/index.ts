#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { discoverAllSessions } from "./discovery.js";
import { readConversation } from "./reader.js";
import { searchSessions, searchByFile, getErrorSolutions, searchPlans } from "./search.js";
import { getStats } from "./stats.js";
import { wasZeroResult, getRecentZeroResults } from "./learnings.js";

const server = new McpServer({
  name: "claude-session-explorer",
  version: "1.1.0",
});

// ── Tool 1: list_sessions ─────────────────────────────────────────────────

server.registerTool(
  "list_sessions",
  {
    description: "List recent Claude sessions (Code, Cowork, Dispatch, CLI) sorted by date",
    inputSchema: {
      limit: z.number().optional().default(20).describe("Max sessions to return"),
      type: z.enum(["code", "cowork", "dispatch", "cli-code"]).optional().describe("Filter by session type"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ limit, type }) => {
    const sessions = await discoverAllSessions(type);
    const sliced = sessions.slice(0, limit);

    const lines = sliced.map((s, i) => [
      `${i + 1}. **${s.title}** [${s.type}]`,
      `   ID: ${s.id}`,
      `   Project: ${s.project} | Model: ${s.model}`,
      `   Created: ${s.createdAt} | Last active: ${s.lastActivityAt}`,
      s.messagePreview ? `   Preview: ${s.messagePreview}` : "",
    ].filter(Boolean).join("\n"));

    return {
      content: [{ type: "text" as const, text: lines.join("\n\n") || "No sessions found." }],
    };
  },
);

// ── Tool 2: search_sessions ───────────────────────────────────────────────

server.registerTool(
  "search_sessions",
  {
    description: "Full-text search across Claude conversations with TF-IDF scoring and fuzzy matching",
    inputSchema: {
      query: z.string().min(1).describe("Search query (supports fuzzy matching)"),
      limit: z.number().optional().default(10).describe("Max matching sessions"),
      type: z.enum(["code", "cowork", "dispatch", "cli-code"]).optional().describe("Filter by session type"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ query, limit, type }) => {
    const hint = wasZeroResult(query)
      ? `\n⚠️ Note: "${query}" returned 0 results previously. Try different keywords.\n`
      : "";

    const results = await searchSessions(query, limit, type);

    const lines = results.map((r, i) => {
      const s = r.session;
      return [
        `${i + 1}. **${s.title}** [${s.type}] (score: ${r.score.toFixed(2)})`,
        `   ID: ${s.id} | Project: ${s.project}`,
        `   Last active: ${s.lastActivityAt}`,
        ...r.snippets.map(sn => `   > ${sn}`),
      ].join("\n");
    });

    return {
      content: [{
        type: "text" as const,
        text: hint + (lines.join("\n\n") || `No results for "${query}".`),
      }],
    };
  },
);

// ── Tool 3: read_session ──────────────────────────────────────────────────

server.registerTool(
  "read_session",
  {
    description: "Read a specific Claude conversation by session ID",
    inputSchema: {
      session_id: z.string().min(4).describe("Session ID (full or partial match, min 4 chars)"),
      limit: z.number().optional().default(0).describe("Max messages (0 = all)"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ session_id, limit }) => {
    const sessions = await discoverAllSessions();
    const session = sessions.find(s => s.id === session_id || s.id.includes(session_id));

    if (!session) {
      return { content: [{ type: "text" as const, text: `No session found matching "${session_id}".` }] };
    }

    const msgLimit = limit > 0 ? limit : undefined;
    const messages = await readConversation(session.filePath, msgLimit);

    if (messages.length === 0 && session.messagePreview) {
      messages.push({ role: "user", content: session.messagePreview });
    }

    if (messages.length === 0) {
      return { content: [{ type: "text" as const, text: `No messages found for session "${session_id}".` }] };
    }

    const lines = messages.map(m => {
      const role = m.role === "user" ? "**User**" : "**Assistant**";
      const ts = m.timestamp ? ` (${m.timestamp})` : "";
      return `${role}${ts}:\n${m.content}`;
    });

    return {
      content: [{ type: "text" as const, text: lines.join("\n\n---\n\n") }],
    };
  },
);

// ── Tool 4: list_projects ─────────────────────────────────────────────────

server.registerTool(
  "list_projects",
  {
    description: "List all Claude projects/workspaces with session counts",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async () => {
    const allSessions = await discoverAllSessions();
    const projectMap = new Map<string, { count: number; types: Set<string>; lastActive: string }>();

    for (const s of allSessions) {
      const existing = projectMap.get(s.project);
      if (existing) {
        existing.count++;
        existing.types.add(s.type);
        if (s.lastActivityAt > existing.lastActive) existing.lastActive = s.lastActivityAt;
      } else {
        projectMap.set(s.project, { count: 1, types: new Set([s.type]), lastActive: s.lastActivityAt });
      }
    }

    const sorted = [...projectMap.entries()].sort((a, b) => b[1].lastActive.localeCompare(a[1].lastActive));
    const lines = sorted.map(([name, info], i) =>
      `${i + 1}. **${name}** — ${info.count} session(s) [${[...info.types].join(", ")}] — Last active: ${info.lastActive}`,
    );

    return {
      content: [{ type: "text" as const, text: lines.join("\n") || "No projects found." }],
    };
  },
);

// ── Tool 5: search_by_file ────────────────────────────────────────────────

server.registerTool(
  "search_by_file",
  {
    description: "Find sessions that touched a specific file (edits, reads, writes)",
    inputSchema: {
      filepath: z.string().min(1).describe("File path to search for"),
      limit: z.number().optional().default(15).describe("Max results"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ filepath, limit }) => {
    const results = await searchByFile(filepath, limit);

    if (results.length === 0) {
      return { content: [{ type: "text" as const, text: `No sessions found that touched "${filepath}".` }] };
    }

    const lines = results.map((r, i) => [
      `${i + 1}. **${r.sessionTitle}** (${r.project})`,
      `   Tool: ${r.toolName} | Session: ${r.sessionId}`,
      r.timestamp ? `   Time: ${r.timestamp}` : "",
    ].filter(Boolean).join("\n"));

    return {
      content: [{ type: "text" as const, text: lines.join("\n\n") }],
    };
  },
);

// ── Tool 6: get_error_solutions ───────────────────────────────────────────

server.registerTool(
  "get_error_solutions",
  {
    description: "Find past solutions to similar errors across your conversation history",
    inputSchema: {
      error_pattern: z.string().min(1).describe("Error message or pattern to search for"),
      limit: z.number().optional().default(5).describe("Max solutions to return"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ error_pattern, limit }) => {
    const results = await getErrorSolutions(error_pattern, limit);

    if (results.length === 0) {
      return { content: [{ type: "text" as const, text: `No past solutions found for "${error_pattern}".` }] };
    }

    const lines = results.map((r, i) => [
      `${i + 1}. **${r.sessionTitle}** (${r.project})`,
      `   Error: ${r.errorPattern}`,
      `   Solution context: ${r.context}`,
      r.timestamp ? `   Time: ${r.timestamp}` : "",
      `   Session: ${r.sessionId}`,
    ].filter(Boolean).join("\n"));

    return {
      content: [{ type: "text" as const, text: lines.join("\n\n") }],
    };
  },
);

// ── Tool 7: search_plans ──────────────────────────────────────────────────

server.registerTool(
  "search_plans",
  {
    description: "Search Claude Code plan files for past implementation approaches and decisions",
    inputSchema: {
      query: z.string().min(1).describe("Search query for plan content"),
      limit: z.number().optional().default(10).describe("Max results"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ query, limit }) => {
    const results = await searchPlans(query, limit);

    if (results.length === 0) {
      return { content: [{ type: "text" as const, text: `No plans found matching "${query}".` }] };
    }

    const lines = results.map((r, i) => [
      `${i + 1}. **${r.file}** (${r.project})`,
      `   Modified: ${r.modifiedAt}`,
      `   Content preview: ${r.content.slice(0, 300)}...`,
    ].join("\n"));

    return {
      content: [{ type: "text" as const, text: lines.join("\n\n") }],
    };
  },
);

// ── Tool 8: get_stats ─────────────────────────────────────────────────────

server.registerTool(
  "get_stats",
  {
    description: "Health check: session counts, cache status, search metrics, and self-healing status",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async () => {
    const stats = await getStats();
    const recentZero = getRecentZeroResults(3);

    const lines = [
      "## Session Explorer Health",
      "",
      `**Total Sessions:** ${stats.totalSessions}`,
      `  - Code: ${stats.sessionCounts.code}`,
      `  - Cowork: ${stats.sessionCounts.cowork}`,
      `  - Dispatch: ${stats.sessionCounts.dispatch}`,
      `  - CLI: ${stats.sessionCounts["cli-code"]}`,
      "",
      `**Projects:** ${stats.projectCount}`,
      "",
      `**Cache:** ${stats.cacheSize} entries | Hit rate: ${(stats.cacheHitRate * 100).toFixed(1)}%`,
      "",
      `**Searches:** ${stats.searchCount} this session | ${stats.zeroResultQueries} zero-result queries recorded`,
    ];

    if (stats.topSearchTerms.length > 0) {
      lines.push("", "**Top searches:**");
      for (const t of stats.topSearchTerms) {
        lines.push(`  - "${t.term}" (${t.count}x)`);
      }
    }

    if (recentZero.length > 0) {
      lines.push("", "**Recent zero-result queries:**");
      for (const q of recentZero) {
        lines.push(`  - "${q.query}" (${q.count}x)`);
      }
    }

    if (stats.errors.length > 0) {
      lines.push("", "**Self-healing: Errors encountered (gracefully handled):**");
      for (const e of stats.errors.slice(0, 5)) {
        lines.push(`  - ${e}`);
      }
    } else {
      lines.push("", "**Self-healing:** All session sources healthy ✓");
    }

    return {
      content: [{ type: "text" as const, text: lines.join("\n") }],
    };
  },
);

// ── Start ─────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
