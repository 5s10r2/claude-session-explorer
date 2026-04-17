import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

import { LRUCache } from "../src/cache.js";
import {
  formatAssistantContent,
  extractUserText,
  extractToolUses,
  readConversation,
} from "../src/reader.js";
import { tokenize } from "../src/search.js";

// ── Test fixtures ─────────────────────────────────────────────────────────

const FIXTURE_DIR = path.join(os.tmpdir(), "claude-session-explorer-test");
const FIXTURE_JSONL = path.join(FIXTURE_DIR, "test-session.jsonl");

const SAMPLE_MESSAGES = [
  {
    type: "user",
    message: { role: "user", content: "Fix the auth bug in src/auth.ts" },
    timestamp: "2025-04-15T10:00:00Z",
    cwd: "/Users/test/my-app",
    slug: "fix-auth-bug",
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      model: "claude-sonnet-4-20250514",
      content: [
        { type: "text", text: "I'll fix the authentication issue." },
        { type: "tool_use", name: "Read", input: { file_path: "src/auth.ts" } },
      ],
    },
    timestamp: "2025-04-15T10:00:05Z",
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "The bug was in the token validation. Fixed now." },
        { type: "tool_use", name: "Edit", input: { file_path: "src/auth.ts", old_string: "bad", new_string: "good" } },
      ],
    },
    timestamp: "2025-04-15T10:01:00Z",
  },
  {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "abc", content: "ok" }] },
    timestamp: "2025-04-15T10:01:05Z",
  },
  {
    type: "user",
    message: { role: "user", content: "Now run the tests" },
    timestamp: "2025-04-15T10:02:00Z",
  },
];

beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const lines = SAMPLE_MESSAGES.map(m => JSON.stringify(m)).join("\n");
  fs.writeFileSync(FIXTURE_JSONL, lines, "utf-8");
});

afterAll(() => {
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
});

// ── Cache Tests ───────────────────────────────────────────────────────────

describe("LRUCache", () => {
  it("returns null for missing keys", () => {
    const cache = new LRUCache<string>();
    expect(cache.get("missing")).toBeNull();
  });

  it("stores and retrieves values", () => {
    const cache = new LRUCache<string>();
    cache.set("key", "value");
    expect(cache.get("key")).toBe("value");
  });

  it("tracks hit rate", () => {
    const cache = new LRUCache<string>();
    cache.set("a", "1");
    cache.get("a");
    cache.get("missing");
    expect(cache.hitRate).toBe(0.5);
  });

  it("evicts LRU entries when full", () => {
    const cache = new LRUCache<string>(2);
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("c", "3");
    expect(cache.get("a")).toBeNull();
    expect(cache.get("b")).toBe("2");
    expect(cache.get("c")).toBe("3");
  });

  it("expires entries after TTL", async () => {
    const cache = new LRUCache<string>(10, 50);
    cache.set("fast", "value");
    expect(cache.get("fast")).toBe("value");
    await new Promise(r => setTimeout(r, 60));
    expect(cache.get("fast")).toBeNull();
  });

  it("invalidates on file mtime change", () => {
    const tmpFile = path.join(FIXTURE_DIR, "cache-test.txt");
    fs.writeFileSync(tmpFile, "v1");
    const cache = new LRUCache<string>();
    cache.set("file", "old", tmpFile);

    // Simulate file modification
    const futureTime = Date.now() + 10000;
    fs.utimesSync(tmpFile, futureTime / 1000, futureTime / 1000);

    expect(cache.get("file", tmpFile)).toBeNull();
  });
});

// ── Reader Tests ──────────────────────────────────────────────────────────

describe("formatAssistantContent", () => {
  it("handles string content", () => {
    expect(formatAssistantContent("hello")).toBe("hello");
  });

  it("extracts text blocks", () => {
    const content = [
      { type: "text", text: "First" },
      { type: "text", text: "Second" },
    ];
    expect(formatAssistantContent(content)).toBe("First\nSecond");
  });

  it("annotates tool_use blocks", () => {
    const content = [
      { type: "text", text: "Fixing..." },
      { type: "tool_use", name: "Edit" },
    ];
    expect(formatAssistantContent(content)).toBe("Fixing...\n[Tool: Edit]");
  });

  it("skips thinking blocks", () => {
    const content = [
      { type: "thinking", text: "internal" },
      { type: "text", text: "visible" },
    ];
    expect(formatAssistantContent(content)).toBe("visible");
  });
});

describe("extractUserText", () => {
  it("returns string content directly", () => {
    expect(extractUserText("hello")).toBe("hello");
  });

  it("filters out tool_result arrays", () => {
    const content = [{ type: "tool_result", tool_use_id: "abc", content: "ok" }];
    expect(extractUserText(content)).toBeNull();
  });

  it("extracts text blocks from arrays", () => {
    const content = [{ type: "text", text: "user message" }];
    expect(extractUserText(content)).toBe("user message");
  });
});

describe("extractToolUses", () => {
  it("returns empty for non-array content", () => {
    expect(extractToolUses("string")).toEqual([]);
  });

  it("extracts tool names and inputs", () => {
    const content = [
      { type: "tool_use", name: "Read", input: { file_path: "a.ts" } },
      { type: "text", text: "whatever" },
      { type: "tool_use", name: "Edit", input: { file_path: "b.ts" } },
    ];
    const result = extractToolUses(content);
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe("Read");
    expect(result[1].name).toBe("Edit");
  });
});

describe("readConversation", () => {
  it("reads messages from JSONL file", async () => {
    const messages = await readConversation(FIXTURE_JSONL);
    expect(messages.length).toBeGreaterThanOrEqual(3);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content).toContain("auth bug");
  });

  it("respects message limit", async () => {
    const messages = await readConversation(FIXTURE_JSONL, 2);
    expect(messages).toHaveLength(2);
  });

  it("returns empty for non-existent files", async () => {
    const messages = await readConversation("/nonexistent/path.jsonl");
    expect(messages).toEqual([]);
  });

  it("filters out tool_result user messages", async () => {
    const messages = await readConversation(FIXTURE_JSONL);
    const userMessages = messages.filter(m => m.role === "user");
    for (const m of userMessages) {
      expect(m.content).not.toContain("tool_result");
    }
  });
});

// ── Search Helpers ────────────────────────────────────────────────────────

describe("tokenize", () => {
  it("lowercases and splits on whitespace", () => {
    expect(tokenize("Hello World")).toEqual(["hello", "world"]);
  });

  it("removes punctuation", () => {
    expect(tokenize("func() => { return; }")).toEqual(["func", "return"]);
  });

  it("filters single-char tokens", () => {
    expect(tokenize("a bb ccc")).toEqual(["bb", "ccc"]);
  });

  it("returns empty for empty string", () => {
    expect(tokenize("")).toEqual([]);
  });
});
