import * as fs from "fs";

interface CacheEntry<T> {
  data: T;
  mtime: number;
  accessedAt: number;
  createdAt: number;
}

export class LRUCache<T> {
  private store = new Map<string, CacheEntry<T>>();
  private maxSize: number;
  private ttlMs: number;
  private hits = 0;
  private misses = 0;

  constructor(maxSize = 200, ttlMs = 60_000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  get(key: string, filePath?: string): T | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }

    if (Date.now() - entry.createdAt > this.ttlMs) {
      this.store.delete(key);
      this.misses++;
      return null;
    }

    if (filePath) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs > entry.mtime) {
          this.store.delete(key);
          this.misses++;
          return null;
        }
      } catch {
        this.store.delete(key);
        this.misses++;
        return null;
      }
    }

    entry.accessedAt = Date.now();
    this.hits++;
    return entry.data;
  }

  set(key: string, data: T, filePath?: string): void {
    if (this.store.size >= this.maxSize) {
      this.evictLRU();
    }

    let mtime = Date.now();
    if (filePath) {
      try {
        mtime = fs.statSync(filePath).mtimeMs;
      } catch { /* use current time */ }
    }

    this.store.set(key, { data, mtime, accessedAt: Date.now(), createdAt: Date.now() });
  }

  clear(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
  }

  get size(): number {
    return this.store.size;
  }

  get hitRate(): number {
    const total = this.hits + this.misses;
    return total === 0 ? 0 : this.hits / total;
  }

  get stats() {
    return { size: this.store.size, hits: this.hits, misses: this.misses, hitRate: this.hitRate };
  }

  private evictLRU(): void {
    let oldest: string | null = null;
    let oldestTime = Infinity;
    for (const [key, entry] of this.store) {
      if (entry.accessedAt < oldestTime) {
        oldestTime = entry.accessedAt;
        oldest = key;
      }
    }
    if (oldest) this.store.delete(oldest);
  }
}
