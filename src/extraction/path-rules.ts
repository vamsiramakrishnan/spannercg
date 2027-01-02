/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import ignore, { type Ignore } from 'ignore';

const INVALID = /^\.{0,2}\/|^\.{0,2}$/;
const LITERAL = /^\/?[\w@+~.-]+(?:\/[\w@+~.-]+)*\/?$/;
const SUFFIX = /^\*(?:\.[\w@+~-]+)+$/;

/**
 * Gitignore rules for whole trees.
 *
 * The `ignore` package tries every pattern on every path. Almost no path
 * matches any, and almost all patterns are plain names. So look names up, and
 * ask the package only about a path that some pattern might match.
 */
export class PathRules {
  private readonly all: Ignore = ignore();
  /** Plain names and root-anchored paths, in lower case like the package compares them. */
  private readonly names = new Set<string>();
  private readonly paths = new Set<string>();
  private readonly suffixes = new Set<string>();
  /** The same for patterns that only match a directory. */
  private readonly dirNames = new Set<string>();
  private readonly dirPaths = new Set<string>();
  private globs: Ignore | null = null;
  private dirGlobs: Ignore | null = null;
  /** Directories, and whether a pattern might match one or any above it. */
  private readonly suspects = new Map<string, boolean>();

  add(patterns: string | readonly string[]): this {
    this.all.add(patterns);
    this.suspects.clear();
    for (const line of typeof patterns === 'string' ? patterns.split(/\r?\n/) : patterns) {
      // A negation can only undo what another pattern did.
      if (!line.trim() || line.startsWith('#') || line.startsWith('!')) continue;
      const text = line.toLowerCase(), dir = line.endsWith('/');
      if (SUFFIX.test(line)) this.suffixes.add(text.slice(1));
      else if (LITERAL.test(line) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(line)) {
        const path = text.slice(text.startsWith('/') ? 1 : 0, dir ? -1 : undefined);
        if (text.startsWith('/') || path.includes('/')) (dir ? this.dirPaths : this.paths).add(path);
        else (dir ? this.dirNames : this.names).add(path);
      } else if (dir) (this.dirGlobs ??= ignore()).add(line);
      else (this.globs ??= ignore()).add(line);
    }
    return this;
  }

  /** `path` is relative to the rules, with a trailing slash if it is a directory. */
  ignores(path: string): boolean {
    return (INVALID.test(path) || this.mayMatch(path)) && this.all.ignores(path);
  }

  private mayMatch(path: string): boolean {
    const dir = path.endsWith('/');
    if (dir) return this.suspect(path.slice(0, -1));
    const slash = path.lastIndexOf('/');
    return slash >= 0 && this.suspect(path.slice(0, slash)) || this.matches(path, path.slice(slash + 1));
  }

  private suspect(dir: string): boolean {
    let known = this.suspects.get(dir);
    if (known === undefined) {
      const slash = dir.lastIndexOf('/'), name = dir.slice(slash + 1);
      known = slash >= 0 && this.suspect(dir.slice(0, slash)) || !name || this.matches(dir, name) ||
        this.dirNames.has(name.toLowerCase()) || this.dirPaths.has(dir.toLowerCase()) ||
        !!this.globs?.ignores(dir + '/') || !!this.dirGlobs?.ignores(dir + '/');
      this.suspects.set(dir, known);
    }
    return known;
  }

  private matches(path: string, name: string): boolean {
    const lower = name.toLowerCase();
    if (this.names.has(lower) || this.paths.size && this.paths.has(path.toLowerCase())) return true;
    if (this.suffixes.size) {
      for (let dot = lower.indexOf('.'); dot >= 0; dot = lower.indexOf('.', dot + 1)) {
        if (this.suffixes.has(lower.slice(dot))) return true;
      }
    }
    return !!this.globs?.ignores(path);
  }
}
