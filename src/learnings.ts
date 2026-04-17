import * as fs from "fs";
import * as path from "path";
import { homedir } from "os";

const LEARNINGS_DIR = path.join(homedir(), ".claude-session-explorer");
const LEARNINGS_FILE = path.join(LEARNINGS_DIR, "learnings.json");

interface LearningsData {
  zeroResultQueries: { query: string; timestamp: string; count: number }[];
  searchFrequency: Record<string, number>;
  totalSearches: number;
}

let data: LearningsData | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const SAVE_DEBOUNCE_MS = 5000;

function ensureDir(): void {
  if (!fs.existsSync(LEARNINGS_DIR)) {
    fs.mkdirSync(LEARNINGS_DIR, { recursive: true });
  }
}

function load(): LearningsData {
  if (data) return data;
  try {
    const raw = fs.readFileSync(LEARNINGS_FILE, "utf-8");
    data = JSON.parse(raw);
    return data!;
  } catch {
    data = { zeroResultQueries: [], searchFrequency: {}, totalSearches: 0 };
    return data;
  }
}

function save(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!data) return;
    ensureDir();
    fs.writeFileSync(LEARNINGS_FILE, JSON.stringify(data, null, 2), "utf-8");
    saveTimer = null;
  }, SAVE_DEBOUNCE_MS);
}

export function recordSearch(query: string, resultCount: number): void {
  const d = load();
  d.totalSearches++;

  const normalized = query.toLowerCase().trim();
  d.searchFrequency[normalized] = (d.searchFrequency[normalized] || 0) + 1;

  if (resultCount === 0) {
    const existing = d.zeroResultQueries.find(q => q.query === normalized);
    if (existing) {
      existing.count++;
      existing.timestamp = new Date().toISOString();
    } else {
      d.zeroResultQueries.push({
        query: normalized,
        timestamp: new Date().toISOString(),
        count: 1,
      });
      if (d.zeroResultQueries.length > 100) {
        d.zeroResultQueries.shift();
      }
    }
  }

  save();
}

export function getTopSearchTerms(limit = 10): { term: string; count: number }[] {
  const d = load();
  return Object.entries(d.searchFrequency)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

export function getZeroResultCount(): number {
  return load().zeroResultQueries.length;
}

export function getTotalSearches(): number {
  return load().totalSearches;
}

export function getRecentZeroResults(limit = 5): { query: string; count: number }[] {
  const d = load();
  return d.zeroResultQueries
    .slice(-limit)
    .reverse()
    .map(q => ({ query: q.query, count: q.count }));
}

export function wasZeroResult(query: string): boolean {
  const normalized = query.toLowerCase().trim();
  return load().zeroResultQueries.some(q => q.query === normalized);
}

function flushSync(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (data) {
    ensureDir();
    fs.writeFileSync(LEARNINGS_FILE, JSON.stringify(data, null, 2), "utf-8");
  }
}

process.on("SIGINT", () => { flushSync(); process.exit(0); });
process.on("SIGTERM", () => { flushSync(); process.exit(0); });
process.on("beforeExit", flushSync);
