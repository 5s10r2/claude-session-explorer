#!/usr/bin/env python3
"""
One-shot bootstrap for the recall index.

Walks the entire JSONL corpus once and builds the SQLite FTS5 index.
Idempotent: subsequent runs are incremental (only appended bytes are read).
Safe to run at any time — the hook itself also runs an incremental sync
on every prompt, so the index never goes stale.

Usage:
    python3 bootstrap.py              # quiet
    python3 bootstrap.py --verbose    # show per-file status
"""
import sys
import time
from pathlib import Path

HOOK_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(HOOK_DIR))

from recall.indexer import sync_all  # noqa: E402


def main() -> int:
    t0 = time.time()
    quiet = "--verbose" not in sys.argv
    s = sync_all(quiet=quiet)
    dt = time.time() - t0
    print(
        f"indexed {s['files_scanned']} files in {dt:.1f}s "
        f"(new={s['new']} appended={s['appended']} "
        f"rebuilt={s['rebuilt']} unchanged={s['unchanged']} rows+={s['rows_added']})"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
