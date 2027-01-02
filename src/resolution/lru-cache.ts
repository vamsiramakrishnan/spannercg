/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * Simple LRU cache: a Map of entries linked in order of use.
 *
 * Used by ReferenceResolver to bound the per-resolver caches that
 * previously grew without limit and OOM'd on large codebases (20k+
 * files). Each cache is sized independently — see `index.ts` for
 * the chosen limits per cache type.
 *
 * Eviction is plain LRU: on `set`, if the cache is full, the
 * least-recently-used entry is evicted. A hit only relinks its entry,
 * without deleting and adding its key again.
 */
interface Entry<K, V> {
  key: K;
  value: V;
  older: Entry<K, V>;
  newer: Entry<K, V>;
}

export class LRUCache<K, V> {
  private readonly max: number;
  private readonly store = new Map<K, Entry<K, V>>();
  /** Ends the list both ways: its `newer` is the oldest entry, its `older` the newest. */
  private readonly end: Entry<K, V>;

  constructor(max: number) {
    if (!Number.isFinite(max) || max <= 0) {
      throw new Error(`LRUCache max must be a positive finite number, got ${max}`);
    }
    this.max = Math.floor(max);
    this.end = {} as Entry<K, V>;
    this.end.older = this.end.newer = this.end;
  }

  get size(): number {
    return this.store.size;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry !== this.end.older) {
      this.unlink(entry);
      this.append(entry);
    }
    return entry.value;
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  set(key: K, value: V): void {
    const known = this.store.get(key);
    if (known) {
      known.value = value;
      this.unlink(known);
      this.append(known);
      return;
    }
    if (this.store.size >= this.max) {
      const oldest = this.end.newer;
      this.unlink(oldest);
      this.store.delete(oldest.key);
    }
    const entry = { key, value } as Entry<K, V>;
    this.append(entry);
    this.store.set(key, entry);
  }

  clear(): void {
    this.store.clear();
    this.end.older = this.end.newer = this.end;
  }

  private unlink(entry: Entry<K, V>): void {
    entry.older.newer = entry.newer;
    entry.newer.older = entry.older;
  }

  private append(entry: Entry<K, V>): void {
    const newest = this.end.older;
    entry.older = newest;
    entry.newer = this.end;
    newest.newer = this.end.older = entry;
  }
}
