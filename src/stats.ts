import type { SessionType, StatsSnapshot } from "./types.js";
import { discoverAllSessions, getDiscoveryErrors, getSessionCache } from "./discovery.js";
import { getTopSearchTerms, getZeroResultCount, getTotalSearches } from "./learnings.js";

let searchCount = 0;

export function incrementSearchCount(): void {
  searchCount++;
}

export async function getStats(): Promise<StatsSnapshot> {
  const sessions = await discoverAllSessions();

  const sessionCounts: Record<SessionType, number> = {
    code: 0,
    cowork: 0,
    dispatch: 0,
    "cli-code": 0,
  };
  const projects = new Set<string>();

  for (const s of sessions) {
    sessionCounts[s.type]++;
    projects.add(s.project);
  }

  const cache = getSessionCache();

  return {
    sessionCounts,
    totalSessions: sessions.length,
    projectCount: projects.size,
    cacheSize: cache.size,
    cacheHitRate: cache.hitRate,
    searchCount,
    zeroResultQueries: getZeroResultCount(),
    topSearchTerms: getTopSearchTerms(5),
    errors: getDiscoveryErrors(),
  };
}
