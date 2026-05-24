"""
FTS5 query helper for the recall index.

Entity extraction + BM25 query with project tagging. Filters out the current
session so the hook never recalls itself.
"""
import re
import sqlite3
from pathlib import Path

from .config import CONFIG

DB_PATH         = Path(CONFIG["paths"]["index_db"])
VENDOR_ALLOWLIST = {v.lower() for v in CONFIG["vendor_allowlist"]}
MIN_ENTITY_LEN   = CONFIG["limits"]["min_entity_len"]

# Things that look like a stable identifier worth keying retrieval on
RE_FILEPATH = re.compile(r"(?:[\w\-./]+/)+[\w\-]+\.(?:ts|tsx|js|jsx|py|dart|md|json|sql|sh|yaml|yml|html|css|scss|rs|go|java|kt|swift)")
RE_PASCAL   = re.compile(r"\b[A-Z][a-z]+(?:[A-Z][a-z0-9]+){1,}\b")
RE_CAMEL    = re.compile(r"\b[a-z]+(?:[A-Z][a-z0-9]+){1,}\b")
RE_SNAKE    = re.compile(r"\b[a-z][a-z0-9]+(?:_[a-z0-9]+){1,}\b")
RE_BACKTICKED = re.compile(r"`([^`]{4,80})`")
RE_QUOTED     = re.compile(r'"([^"]{8,80})"')

_TICKET_PREFIXES = "|".join(re.escape(p) for p in CONFIG["ticket_prefixes"])
RE_TICKET = re.compile(rf"\b(?:{_TICKET_PREFIXES})[-_ ]?\d{{1,5}}\b", re.I) if _TICKET_PREFIXES else None

# Generic stopwords — too noisy to ever key recall on
STOPWORDS = {
    "the", "and", "for", "this", "that", "with", "from", "have", "has", "you", "your",
    "should", "would", "could", "what", "when", "where", "which", "how", "why", "into",
    "about", "their", "there", "them", "they", "these", "those", "true", "false", "null",
    "function", "const", "let", "var", "return", "import", "export", "default", "class",
    "interface", "type", "string", "number", "boolean", "object", "array", "promise",
    "claude", "code", "user", "assistant", "session", "prompt", "context", "memory",
    "request", "response", "message", "content", "text", "tool", "agent",
}
STOPWORDS.update(w.lower() for w in CONFIG["extra_stopwords"])


def _is_useful(token: str) -> bool:
    t = token.lower()
    if len(t) < MIN_ENTITY_LEN:
        return False
    if t in STOPWORDS:
        return False
    if t.isdigit():
        return False
    return True


def extract_entities(prompt: str) -> list[str]:
    """Pull a deduped, ordered list of high-signal tokens from the prompt."""
    out: list[str] = []
    seen: set[str] = set()

    def add(token: str) -> None:
        t = token.strip()
        if not t:
            return
        key = t.lower()
        if key in seen:
            return
        if not _is_useful(t):
            return
        seen.add(key)
        out.append(t)

    for m in RE_FILEPATH.findall(prompt):
        add(m)
    if RE_TICKET is not None:
        for m in RE_TICKET.findall(prompt):
            add(m)
    for m in RE_BACKTICKED.findall(prompt):
        for sub in re.split(r"[\s,;()\[\]{}]+", m):
            add(sub)
    for m in RE_QUOTED.findall(prompt):
        for sub in re.split(r"[\s,;()\[\]{}]+", m):
            add(sub)
    for m in RE_PASCAL.findall(prompt):
        add(m)
    for m in RE_CAMEL.findall(prompt):
        add(m)
    for m in RE_SNAKE.findall(prompt):
        add(m)
    for word in re.findall(r"\b[A-Za-z][A-Za-z0-9]+\b", prompt):
        if word.lower() in VENDOR_ALLOWLIST:
            add(word)

    return out


def _build_fts_query(entities: list[str]) -> str:
    """Quote each entity as an FTS5 phrase literal, OR them together."""
    parts = []
    for e in entities:
        cleaned = e.replace('"', "").strip()
        if cleaned:
            parts.append(f'"{cleaned}"')
    return " OR ".join(parts)


def search(entities: list[str], limit: int, exclude_session: str | None = None) -> list[dict]:
    """Run a BM25-ranked FTS5 query and return formatted hits (deduped by session)."""
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        return []
    if limit <= 0 or not entities or not DB_PATH.exists():
        return []
    fts_q = _build_fts_query(entities)
    if not fts_q:
        return []

    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    try:
        sql = """
            SELECT text, session_id, project, ts, role, bm25(turns) AS score
            FROM turns
            WHERE turns MATCH ?
        """
        params: list = [fts_q]
        if exclude_session:
            sql += " AND session_id != ?"
            params.append(exclude_session)
        sql += " ORDER BY score LIMIT ?"
        params.append(limit * 3)  # overfetch, then dedupe by session below
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.OperationalError:
        return []
    finally:
        conn.close()

    seen: set[str] = set()
    hits: list[dict] = []
    for r in rows:
        sid = r["session_id"]
        if sid in seen:
            continue
        seen.add(sid)
        hits.append({
            "text": r["text"],
            "session_id": sid,
            "project": r["project"],
            "ts": r["ts"],
            "role": r["role"],
            "score": float(r["score"]),
        })
        if len(hits) >= limit:
            break
    return hits


if __name__ == "__main__":
    import sys
    q = " ".join(sys.argv[1:]) or "test"
    ents = extract_entities(q)
    print(f"entities: {ents}")
    for h in search(ents, limit=3):
        print(f"  [{h['project']}/{h['session_id'][:8]} {h['ts'][:10]} score={h['score']:.2f}] {h['text'][:120]}")
