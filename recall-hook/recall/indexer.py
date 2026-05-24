"""
Incremental FTS5 indexer for Claude Code JSONL conversation logs.

Indexes user prompts and assistant text responses across all
PROJECTS_DIR/**/*.jsonl into a single SQLite FTS5 db, keyed for cross-project
retrieval with visible project tags.

Incremental: tracks (file_path, last_size, last_mtime) per JSONL and
seeks to last_size on next run so appended lines are the only ones parsed.
Truncation triggers a per-file rebuild.
"""
import json
import os
import sqlite3
import time
from pathlib import Path

from .config import CONFIG

PROJECTS_DIR = Path(CONFIG["paths"]["projects_dir"])
DB_PATH      = Path(CONFIG["paths"]["index_db"])

INDEXABLE_TYPES   = {"user", "assistant"}
SKIP_USER_PREFIXES = tuple(CONFIG["skip_user_prefixes"])
MAX_TEXT_LEN       = CONFIG["limits"]["max_text_len_per_turn"]


SCHEMA_VERSION = 1


def open_db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    # Wait up to 2s when another process holds the write lock instead of
    # raising SQLITE_BUSY immediately (matters when prompt hooks fire in
    # parallel terminals).
    conn.execute("PRAGMA busy_timeout=2000")
    conn.executescript(f"""
        PRAGMA user_version = {SCHEMA_VERSION};
        CREATE VIRTUAL TABLE IF NOT EXISTS turns USING fts5(
            text,
            session_id UNINDEXED,
            project    UNINDEXED,
            ts         UNINDEXED,
            role       UNINDEXED,
            file_path  UNINDEXED,
            line_no    UNINDEXED,
            tokenize='porter unicode61'
        );
        CREATE TABLE IF NOT EXISTS indexed_files (
            file_path  TEXT PRIMARY KEY,
            last_size  INTEGER NOT NULL,
            last_mtime REAL NOT NULL,
            indexed_at TEXT NOT NULL
        );
    """)
    return conn


def project_tag_from_cwd(cwd: str | None) -> str:
    """Last path component of cwd is the project tag (e.g. 'my-app')."""
    if not cwd:
        return "unknown"
    return os.path.basename(cwd.rstrip("/")) or "unknown"


def extract_text(role: str, content) -> str | None:
    """Pull plain text out of a user/assistant message content payload."""
    if role == "user":
        if isinstance(content, str):
            text = content
        elif isinstance(content, list):
            parts = [c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text"]
            text = "\n".join(p for p in parts if p)
        else:
            return None
        text = text.strip()
        if not text or text.startswith(SKIP_USER_PREFIXES):
            return None
        return text[:MAX_TEXT_LEN]

    if role == "assistant":
        if not isinstance(content, list):
            return None
        parts = [c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text"]
        text = "\n".join(p for p in parts if p).strip()
        if not text:
            return None
        return text[:MAX_TEXT_LEN]

    return None


def index_file(
    conn: sqlite3.Connection,
    jsonl_path: Path,
    start_offset: int = 0,
    start_line_no: int = 0,
) -> tuple[int, int, int]:
    """Index a single JSONL from byte offset onwards.

    Returns (rows_inserted, end_offset, end_line_no). ``start_line_no`` is
    the absolute line index of the byte at ``start_offset`` (so appended
    rows get correct file-absolute line numbers).
    """
    rows = 0
    line_no = start_line_no
    with jsonl_path.open("rb") as f:
        if start_offset > 0:
            f.seek(start_offset)
        for raw in f:
            line_no += 1
            try:
                d = json.loads(raw)
            except json.JSONDecodeError:
                continue
            t = d.get("type")
            if t not in INDEXABLE_TYPES:
                continue
            msg = d.get("message") or {}
            if not isinstance(msg, dict):
                continue
            role = msg.get("role")
            if role not in ("user", "assistant"):
                continue
            text = extract_text(role, msg.get("content"))
            if not text:
                continue
            conn.execute(
                "INSERT INTO turns(text, session_id, project, ts, role, file_path, line_no) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    text,
                    d.get("sessionId") or "",
                    project_tag_from_cwd(d.get("cwd")),
                    d.get("timestamp") or "",
                    role,
                    str(jsonl_path),
                    line_no,
                ),
            )
            rows += 1
        end_offset = f.tell()
    return rows, end_offset, line_no


def _looks_like_append(jsonl_path: Path, last_size: int) -> bool:
    """Cheap sanity check: the byte just before last_size should be a newline
    on a true append. If it isn't, the file was likely truncated+regrown to a
    different layout, so we rebuild rather than seeking into mid-record."""
    if last_size <= 0:
        return True
    try:
        with jsonl_path.open("rb") as f:
            f.seek(last_size - 1)
            return f.read(1) == b"\n"
    except OSError:
        return False


def _count_lines_to(jsonl_path: Path, byte_offset: int) -> int:
    """Count newlines up to byte_offset — used to recover absolute line_no
    on an append after the previous run didn't record it."""
    if byte_offset <= 0:
        return 0
    count = 0
    try:
        with jsonl_path.open("rb") as f:
            remaining = byte_offset
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                count += chunk.count(b"\n")
                remaining -= len(chunk)
    except OSError:
        return 0
    return count


def sync_one(conn: sqlite3.Connection, jsonl_path: Path) -> tuple[str, int]:
    """Reconcile one JSONL against the index. Returns (status, rows_added)."""
    stat = jsonl_path.stat()
    cur = conn.execute(
        "SELECT last_size, last_mtime FROM indexed_files WHERE file_path = ?",
        (str(jsonl_path),),
    )
    row = cur.fetchone()
    if row is None:
        rows, end_offset, _ = index_file(conn, jsonl_path, 0, 0)
        conn.execute(
            "INSERT INTO indexed_files(file_path, last_size, last_mtime, indexed_at) VALUES (?, ?, ?, ?)",
            (str(jsonl_path), end_offset, stat.st_mtime, time.strftime("%Y-%m-%dT%H:%M:%S")),
        )
        return "new", rows

    last_size, last_mtime = row
    if stat.st_size == last_size and stat.st_mtime == last_mtime:
        return "unchanged", 0

    if stat.st_size < last_size or not _looks_like_append(jsonl_path, last_size):
        conn.execute("DELETE FROM turns WHERE file_path = ?", (str(jsonl_path),))
        rows, end_offset, _ = index_file(conn, jsonl_path, 0, 0)
        status = "rebuilt"
    else:
        start_line = _count_lines_to(jsonl_path, last_size)
        rows, end_offset, _ = index_file(conn, jsonl_path, last_size, start_line)
        status = "appended"

    conn.execute(
        "UPDATE indexed_files SET last_size = ?, last_mtime = ?, indexed_at = ? WHERE file_path = ?",
        (end_offset, stat.st_mtime, time.strftime("%Y-%m-%dT%H:%M:%S"), str(jsonl_path)),
    )
    return status, rows


def sync_all(quiet: bool = True) -> dict:
    """Walk every JSONL and reconcile. Returns summary counts."""
    summary = {"files_scanned": 0, "rows_added": 0, "new": 0, "appended": 0, "rebuilt": 0, "unchanged": 0}
    if not PROJECTS_DIR.exists():
        return summary
    conn = open_db()
    try:
        for jsonl_path in sorted(PROJECTS_DIR.rglob("*.jsonl")):
            summary["files_scanned"] += 1
            try:
                status, rows = sync_one(conn, jsonl_path)
            except Exception as e:
                if not quiet:
                    print(f"  ! skip {jsonl_path.name}: {e}")
                continue
            summary[status] = summary.get(status, 0) + 1
            summary["rows_added"] += rows
            if not quiet and status != "unchanged":
                print(f"  {status:9s} +{rows:4d} rows  {jsonl_path.parent.name}/{jsonl_path.name}")
            if summary["files_scanned"] % 50 == 0:
                conn.commit()
        conn.commit()
    finally:
        conn.close()
    return summary


if __name__ == "__main__":
    import sys
    t0 = time.time()
    quiet = "--verbose" not in sys.argv
    s = sync_all(quiet=quiet)
    dt = time.time() - t0
    print(f"indexed {s['files_scanned']} files in {dt:.1f}s "
          f"(new={s['new']} appended={s['appended']} rebuilt={s['rebuilt']} "
          f"unchanged={s['unchanged']} rows+={s['rows_added']})")
