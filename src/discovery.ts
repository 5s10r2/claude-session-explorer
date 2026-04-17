import * as fs from "fs";
import * as path from "path";
import { homedir } from "os";
import type { SessionMeta, SessionType } from "./types.js";
import { streamJsonlMessages, extractUserText } from "./reader.js";
import { LRUCache } from "./cache.js";

const HOME = homedir();
const CLAUDE_APP_SUPPORT = path.join(HOME, "Library", "Application Support", "Claude");
const CODE_SESSIONS_DIR = path.join(CLAUDE_APP_SUPPORT, "claude-code-sessions");
const AGENT_SESSIONS_DIR = path.join(CLAUDE_APP_SUPPORT, "local-agent-mode-sessions");
const CLI_PROJECTS_DIR = path.join(HOME, ".claude", "projects");

const sessionCache = new LRUCache<SessionMeta[]>(50);
const errors: string[] = [];

export function getDiscoveryErrors(): string[] {
  return [...errors];
}

export function getSessionCache() {
  return sessionCache;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max) + "...";
}

function msToIso(ms: number): string {
  return new Date(ms).toISOString();
}

function safeReadJson(filePath: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

function getWorkspaceEnvDirs(baseDir: string): string[] {
  const dirs: string[] = [];
  try {
    if (!fs.existsSync(baseDir)) return dirs;
    for (const ws of fs.readdirSync(baseDir)) {
      const wsPath = path.join(baseDir, ws);
      try {
        if (!fs.statSync(wsPath).isDirectory() || ws.startsWith(".")) continue;
        for (const env of fs.readdirSync(wsPath)) {
          const envPath = path.join(wsPath, env);
          try {
            if (fs.statSync(envPath).isDirectory() && !env.startsWith(".")) {
              dirs.push(envPath);
            }
          } catch { /* skip unreadable env dirs */ }
        }
      } catch { /* skip unreadable workspace dirs */ }
    }
  } catch (e: any) {
    errors.push(`getWorkspaceEnvDirs(${baseDir}): ${e.message}`);
  }
  return dirs;
}

async function discoverCodeDesktopSessions(): Promise<SessionMeta[]> {
  const cacheKey = "code-desktop";
  const cached = sessionCache.get(cacheKey);
  if (cached) return cached;

  const sessions: SessionMeta[] = [];
  for (const envDir of getWorkspaceEnvDirs(CODE_SESSIONS_DIR)) {
    try {
      const files = fs.readdirSync(envDir).filter(f => f.startsWith("local_") && f.endsWith(".json"));
      for (const file of files) {
        const metaPath = path.join(envDir, file);
        const meta = safeReadJson(metaPath);
        if (!meta) continue;

        const cliSessionId = meta.cliSessionId;
        let messagePath = "";

        if (cliSessionId && fs.existsSync(CLI_PROJECTS_DIR)) {
          for (const proj of fs.readdirSync(CLI_PROJECTS_DIR)) {
            const candidate = path.join(CLI_PROJECTS_DIR, proj, `${cliSessionId}.jsonl`);
            if (fs.existsSync(candidate)) {
              messagePath = candidate;
              break;
            }
          }
        }

        const cwd = meta.cwd || "";
        sessions.push({
          id: meta.sessionId || file.replace(".json", ""),
          type: "code",
          title: meta.title || "Untitled",
          project: cwd ? path.basename(cwd) : "Unknown",
          createdAt: meta.createdAt ? msToIso(meta.createdAt) : "",
          lastActivityAt: meta.lastActivityAt ? msToIso(meta.lastActivityAt) : "",
          model: meta.model || "",
          messagePreview: meta.initialMessage ? truncate(meta.initialMessage, 150) : "",
          filePath: messagePath,
          metadataPath: metaPath,
        });
      }
    } catch (e: any) {
      errors.push(`discoverCodeDesktopSessions(${envDir}): ${e.message}`);
    }
  }

  sessionCache.set(cacheKey, sessions);
  return sessions;
}

async function discoverAgentSessions(type: "cowork" | "dispatch"): Promise<SessionMeta[]> {
  const cacheKey = `agent-${type}`;
  const cached = sessionCache.get(cacheKey);
  if (cached) return cached;

  const sessions: SessionMeta[] = [];
  for (const envDir of getWorkspaceEnvDirs(AGENT_SESSIONS_DIR)) {
    try {
      const searchDir = type === "dispatch" ? path.join(envDir, "agent") : envDir;
      if (!fs.existsSync(searchDir)) continue;

      const files = fs.readdirSync(searchDir).filter(f => {
        if (!f.startsWith("local_") || !f.endsWith(".json")) return false;
        if (type === "cowork") return !f.includes("ditto_");
        return true;
      });

      for (const file of files) {
        const metaPath = path.join(searchDir, file);
        const meta = safeReadJson(metaPath);
        if (!meta) continue;

        const sessionDirName = file.replace(".json", "");
        const auditPath = path.join(searchDir, sessionDirName, "audit.jsonl");

        sessions.push({
          id: meta.sessionId || sessionDirName,
          type,
          title: meta.title || meta.processName || "Untitled",
          project: meta.userSelectedFolders?.[0] ? path.basename(meta.userSelectedFolders[0]) : "Unknown",
          createdAt: meta.createdAt ? msToIso(meta.createdAt) : "",
          lastActivityAt: meta.lastActivityAt ? msToIso(meta.lastActivityAt) : "",
          model: meta.model || "",
          messagePreview: meta.initialMessage ? truncate(meta.initialMessage, 150) : "",
          filePath: auditPath,
          metadataPath: metaPath,
        });
      }
    } catch (e: any) {
      errors.push(`discoverAgentSessions(${type}, ${envDir}): ${e.message}`);
    }
  }

  sessionCache.set(cacheKey, sessions);
  return sessions;
}

async function discoverCliSessions(): Promise<SessionMeta[]> {
  const cacheKey = "cli-code";
  const cached = sessionCache.get(cacheKey);
  if (cached) return cached;

  const sessions: SessionMeta[] = [];
  if (!fs.existsSync(CLI_PROJECTS_DIR)) return sessions;

  const desktopCodeSessions = await discoverCodeDesktopSessions();
  const coveredCliIds = new Set(
    desktopCodeSessions.map(s => path.basename(s.filePath, ".jsonl")).filter(Boolean),
  );

  try {
    for (const proj of fs.readdirSync(CLI_PROJECTS_DIR)) {
      const projDir = path.join(CLI_PROJECTS_DIR, proj);
      try {
        if (!fs.statSync(projDir).isDirectory()) continue;

        const jsonlFiles = fs.readdirSync(projDir).filter(f => f.endsWith(".jsonl"));
        for (const file of jsonlFiles) {
          const sessionId = file.replace(".jsonl", "");
          if (coveredCliIds.has(sessionId)) continue;

          const filePath = path.join(projDir, file);
          const stat = fs.statSync(filePath);

          let title = "";
          let project = "";
          let firstUserMsg = "";
          let timestamp = "";
          let model = "";

          await streamJsonlMessages(filePath, (line) => {
            if (line.type === "user" && line.message?.role === "user") {
              const text = extractUserText(line.message.content);
              if (text && !firstUserMsg) {
                firstUserMsg = text;
                if (line.slug) title = line.slug;
                if (line.cwd) project = path.basename(line.cwd);
                if (line.timestamp) timestamp = line.timestamp;
              }
            }
            if (line.type === "assistant" && line.message?.model && !model) {
              model = line.message.model;
            }
            if (firstUserMsg && model) return true;
          });

          sessions.push({
            id: sessionId,
            type: "cli-code",
            title: title || "CLI Session",
            project: project || proj.replace(/^-/, "/").replace(/-/g, "/").split("/").pop() || proj,
            createdAt: timestamp || stat.birthtime.toISOString(),
            lastActivityAt: stat.mtime.toISOString(),
            model,
            messagePreview: truncate(firstUserMsg, 150),
            filePath,
          });
        }
      } catch (e: any) {
        errors.push(`discoverCliSessions(${proj}): ${e.message}`);
      }
    }
  } catch (e: any) {
    errors.push(`discoverCliSessions: ${e.message}`);
  }

  sessionCache.set(cacheKey, sessions);
  return sessions;
}

export async function discoverAllSessions(typeFilter?: SessionType): Promise<SessionMeta[]> {
  // Discover code desktop sessions first — CLI dedup depends on this cache being warm
  let codeSessions: SessionMeta[] = [];
  if (!typeFilter || typeFilter === "code") {
    codeSessions = await discoverCodeDesktopSessions();
  }

  const tasks: Promise<SessionMeta[]>[] = [];
  if (!typeFilter || typeFilter === "code") tasks.push(Promise.resolve(codeSessions));
  if (!typeFilter || typeFilter === "cowork") tasks.push(discoverAgentSessions("cowork"));
  if (!typeFilter || typeFilter === "dispatch") tasks.push(discoverAgentSessions("dispatch"));
  if (!typeFilter || typeFilter === "cli-code") tasks.push(discoverCliSessions());

  const allResults = await Promise.all(tasks);
  const results = allResults.flat();

  results.sort((a, b) => {
    const ta = a.lastActivityAt || a.createdAt;
    const tb = b.lastActivityAt || b.createdAt;
    return tb.localeCompare(ta);
  });

  return results;
}
