import * as fs from "fs";
import * as path from "path";
import { homedir } from "os";
import type {
  SessionMeta,
  SessionType,
  SearchResult,
  FileOperation,
  ErrorSolution,
  PlanResult,
} from "./types.js";
import { discoverAllSessions } from "./discovery.js";
import {
  streamJsonlMessages,
  formatAssistantContent,
  extractUserText,
  extractToolUses,
} from "./reader.js";
import { recordSearch } from "./learnings.js";
import { incrementSearchCount } from "./stats.js";

const CLI_PROJECTS_DIR = path.join(homedir(), ".claude", "projects");

// ── TF-IDF Helpers ────────────────────────────────────────────────────────

export function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^\w\s-]/g, " ").split(/\s+/).filter(t => t.length > 1);
}

function editDistance(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const matrix: number[][] = [];
  for (let i = 0; i <= a.length; i++) matrix[i] = [i];
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost,
      );
    }
  }
  return matrix[a.length][b.length];
}

function exactMatch(query: string, text: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase());
}

function fuzzyMatch(query: string, text: string, threshold = 0.3): boolean {
  if (!query || !text) return false;
  if (exactMatch(query, text)) return true;

  const qTokens = tokenize(query);
  const tTokens = tokenize(text);
  const tTokensCapped = tTokens.slice(0, 200);

  for (const qt of qTokens) {
    for (const tt of tTokensCapped) {
      const maxLen = Math.max(qt.length, tt.length);
      if (maxLen === 0) continue;
      const dist = editDistance(qt, tt);
      if (dist / maxLen <= threshold) return true;
    }
  }
  return false;
}

function calculateTfIdfScore(query: string, text: string, totalDocs: number, docFreq: Map<string, number>): number {
  const qTokens = tokenize(query);
  const tTokens = tokenize(text);
  if (qTokens.length === 0 || tTokens.length === 0) return 0;

  const termCounts = new Map<string, number>();
  for (const t of tTokens) {
    termCounts.set(t, (termCounts.get(t) || 0) + 1);
  }

  let score = 0;
  for (const qt of qTokens) {
    const tf = (termCounts.get(qt) || 0) / tTokens.length;
    const df = docFreq.get(qt) || 1;
    const idf = Math.log(1 + totalDocs / df);
    score += tf * idf;
  }

  return score;
}

function timeDecay(dateStr: string, halfLifeDays = 14): number {
  if (!dateStr) return 0.5;
  const age = (Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24);
  return Math.exp(-0.693 * age / halfLifeDays);
}

// ── Search Sessions (two-pass TF-IDF) ─────────────────────────────────────

interface SessionCandidate {
  session: SessionMeta;
  snippets: string[];
  metadataScore: number;
  matchedText: string;
}

export async function searchSessions(
  query: string,
  limit: number,
  typeFilter?: SessionType,
): Promise<SearchResult[]> {
  if (!query.trim()) return [];
  incrementSearchCount();
  const allSessions = await discoverAllSessions(typeFilter);
  const queryLower = query.toLowerCase();
  const qTokens = tokenize(query);

  // Pass 1: collect candidates and build document frequency
  const candidates: SessionCandidate[] = [];
  const docFreq = new Map<string, number>();

  for (const session of allSessions) {
    let metadataScore = 0;
    const snippets: string[] = [];
    let matchedText = "";

    const titleMatch = fuzzyMatch(query, session.title);
    const projectMatch = fuzzyMatch(query, session.project);
    const previewMatch = session.messagePreview.toLowerCase().includes(queryLower);

    if (titleMatch) metadataScore += 5;
    if (projectMatch) metadataScore += 3;
    if (previewMatch) metadataScore += 2;

    if (titleMatch || projectMatch || previewMatch) {
      snippets.push(`[metadata] ${session.title} — ${session.project}`);
    }

    if (!session.filePath || !fs.existsSync(session.filePath)) {
      if (metadataScore > 0) {
        candidates.push({ session, snippets, metadataScore, matchedText: "" });
      }
      continue;
    }

    const sessionTexts: string[] = [];
    await streamJsonlMessages(session.filePath, (line) => {
      if (snippets.length >= 3) return true;

      let text = "";
      if (line.type === "user" && line.message?.role === "user") {
        text = extractUserText(line.message.content) || "";
      } else if (line.type === "assistant" && line.message?.role === "assistant") {
        text = formatAssistantContent(line.message.content);
      }

      if (text && exactMatch(query, text)) {
        sessionTexts.push(text);
        const idx = text.toLowerCase().indexOf(queryLower);
        if (idx >= 0) {
          const start = Math.max(0, idx - 80);
          const end = Math.min(text.length, idx + query.length + 80);
          snippets.push(
            (start > 0 ? "..." : "") + text.slice(start, end) + (end < text.length ? "..." : ""),
          );
        } else {
          snippets.push(text.slice(0, 160) + (text.length > 160 ? "..." : ""));
        }
      }
    });

    if (snippets.length > 0 || metadataScore > 0) {
      matchedText = sessionTexts.join(" ");

      const tTokens = new Set(tokenize(matchedText));
      for (const qt of qTokens) {
        if (tTokens.has(qt)) {
          docFreq.set(qt, (docFreq.get(qt) || 0) + 1);
        }
      }

      candidates.push({ session, snippets, metadataScore, matchedText });
    }
  }

  // Pass 2: score with TF-IDF using complete document frequencies
  const totalDocs = candidates.length || 1;
  const results: SearchResult[] = candidates.map(c => {
    let score = c.metadataScore;

    if (c.matchedText) {
      score += calculateTfIdfScore(query, c.matchedText, totalDocs, docFreq);
    }

    score *= timeDecay(c.session.lastActivityAt);

    return { session: c.session, snippets: c.snippets, score };
  });

  results.sort((a, b) => b.score - a.score);
  const sliced = results.slice(0, limit);

  recordSearch(query, sliced.length);

  return sliced;
}

// ── Search by File ────────────────────────────────────────────────────────

export async function searchByFile(
  filePath: string,
  limit: number,
): Promise<FileOperation[]> {
  if (!filePath.trim()) return [];
  incrementSearchCount();
  const allSessions = await discoverAllSessions();
  const results: FileOperation[] = [];
  const fileBasename = path.basename(filePath);
  const fileLower = filePath.toLowerCase();

  for (const session of allSessions) {
    if (results.length >= limit) break;
    if (!session.filePath || !fs.existsSync(session.filePath)) continue;

    await streamJsonlMessages(session.filePath, (line) => {
      if (results.length >= limit) return true;

      if (line.type === "assistant" && line.message?.role === "assistant") {
        const tools = extractToolUses(line.message.content);
        for (const tool of tools) {
          const toolInput = JSON.stringify(tool.input || "").toLowerCase();
          if (
            toolInput.includes(fileLower) ||
            toolInput.includes(fileBasename.toLowerCase())
          ) {
            results.push({
              sessionId: session.id,
              sessionTitle: session.title,
              project: session.project,
              filePath: filePath,
              toolName: tool.name,
              timestamp: line._audit_timestamp || line.timestamp,
            });
          }
        }
      }
    });
  }

  recordSearch(`file:${filePath}`, results.length);
  return results;
}

// ── Error Solutions ───────────────────────────────────────────────────────

export async function getErrorSolutions(
  errorPattern: string,
  limit: number,
): Promise<ErrorSolution[]> {
  incrementSearchCount();
  const allSessions = await discoverAllSessions();
  const results: ErrorSolution[] = [];
  const patternLower = errorPattern.toLowerCase();

  for (const session of allSessions) {
    if (results.length >= limit) break;
    if (!session.filePath || !fs.existsSync(session.filePath)) continue;

    let lastError = "";
    await streamJsonlMessages(session.filePath, (line) => {
      if (results.length >= limit) return true;

      if (line.type === "user" && line.message?.role === "user") {
        const text = extractUserText(line.message.content) || "";
        if (text.toLowerCase().includes(patternLower)) {
          lastError = text;
        }
      }

      if (lastError && line.type === "assistant" && line.message?.role === "assistant") {
        const response = formatAssistantContent(line.message.content);
        if (response.length > 50) {
          results.push({
            sessionId: session.id,
            sessionTitle: session.title,
            project: session.project,
            errorPattern: lastError.slice(0, 200),
            context: response.slice(0, 500),
            timestamp: line._audit_timestamp || line.timestamp,
          });
          lastError = "";
        }
      }
    });
  }

  recordSearch(`error:${errorPattern}`, results.length);
  return results;
}

// ── Search Plans ──────────────────────────────────────────────────────────

export async function searchPlans(
  query: string,
  limit: number,
): Promise<PlanResult[]> {
  incrementSearchCount();
  const results: PlanResult[] = [];
  const queryLower = query.toLowerCase();

  if (!fs.existsSync(CLI_PROJECTS_DIR)) return results;

  try {
    for (const proj of fs.readdirSync(CLI_PROJECTS_DIR)) {
      if (results.length >= limit) break;
      const plansDir = path.join(CLI_PROJECTS_DIR, proj, "plans");
      if (!fs.existsSync(plansDir)) continue;

      try {
        for (const file of fs.readdirSync(plansDir)) {
          if (results.length >= limit) break;
          if (!file.endsWith(".md")) continue;

          const planPath = path.join(plansDir, file);
          try {
            const content = fs.readFileSync(planPath, "utf-8");
            if (content.toLowerCase().includes(queryLower)) {
              const stat = fs.statSync(planPath);
              results.push({
                file,
                project: proj.replace(/^-/, "/").replace(/-/g, "/").split("/").pop() || proj,
                content: content.slice(0, 1000),
                modifiedAt: stat.mtime.toISOString(),
              });
            }
          } catch { /* skip unreadable plan files */ }
        }
      } catch { /* skip unreadable plans dirs */ }
    }
  } catch { /* skip if projects dir unreadable */ }

  recordSearch(`plan:${query}`, results.length);
  return results;
}
