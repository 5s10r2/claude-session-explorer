export type SessionType = "code" | "cowork" | "dispatch" | "cli-code";

export interface SessionMeta {
  id: string;
  type: SessionType;
  title: string;
  project: string;
  createdAt: string;
  lastActivityAt: string;
  model: string;
  messagePreview: string;
  filePath: string;
  metadataPath?: string;
}

export interface FormattedMessage {
  role: "user" | "assistant";
  content: string;
  timestamp?: string;
}

export interface SearchResult {
  session: SessionMeta;
  snippets: string[];
  score: number;
}

export interface FileOperation {
  sessionId: string;
  sessionTitle: string;
  project: string;
  filePath: string;
  toolName: string;
  timestamp?: string;
}

export interface ErrorSolution {
  sessionId: string;
  sessionTitle: string;
  project: string;
  errorPattern: string;
  context: string;
  timestamp?: string;
}

export interface PlanResult {
  file: string;
  project: string;
  content: string;
  modifiedAt: string;
}

export interface StatsSnapshot {
  sessionCounts: Record<SessionType, number>;
  totalSessions: number;
  projectCount: number;
  cacheSize: number;
  cacheHitRate: number;
  searchCount: number;
  zeroResultQueries: number;
  topSearchTerms: { term: string; count: number }[];
  errors: string[];
}
