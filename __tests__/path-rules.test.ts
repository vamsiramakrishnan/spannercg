/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import ignore from 'ignore';
import { expect, it } from 'vitest';
import { PathRules } from '../src/extraction/path-rules';

const PATTERNS = ['dist/', 'dist', '/dist', 'build/', 'a/b', '/a/b/', 'a/b/c.ts', '*.log', '*.min.js', '*.egg-info/', 'cmake-*/', '**/res/x*/',
  'foo*', '**/b', 'a/**', 'a/**/c.ts', '*.ts', '.env', '.env.*', 'Vendor/', 'x y', 'x\\ y', 'b ', '[ab].ts', '?', '#c', '\\#c', '', '  ', '/',
  '.', './a', '../a', '*', '/*', '*/', 'a//b', 'c.TS', 'K.ts', 'dist/*', 'e.app.src', '~tmp', 'a+b', '@scope/', '\\!b', '/.env', 'é/'];
const NAMES = ['a', 'b', 'c.ts', 'C.ts', 'dist', 'DIST', 'build', 'x.log', '.log', 'y.min.js', 'p.egg-info', 'cmake-x', 'res', 'xml', 'foo', 'foobar',
  '.env', '.env.local', 'vendor', 'x y', '#c', '!b', 'e.app.src', '~tmp', 'a+b', '@scope', 'é', 'K.ts', '\u212a.ts', 'z'];

it('decides like the ignore package, whatever the rules and paths', () => {
  let state = 11;
  const random = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; };
  const pick = (from: string[]) => from[random(from.length)]!;
  const ask = (rules: { ignores(path: string): boolean }, path: string) => {
    try { return rules.ignores(path); } catch (err) { return String(err); }
  };
  let ignored = 0;
  for (let round = 0; round < 3_000; round++) {
    const lines = Array.from({ length: 1 + random(6) }, () => (random(4) ? '' : '!') + pick(PATTERNS));
    const asText = random(2);
    const ours = new PathRules().add(asText ? lines.join(random(2) ? '\n' : '\r\n') : lines);
    const theirs = ignore().add(asText ? lines.join('\n') : lines);
    for (let k = 0; k < 12; k++) {
      const path = Array.from({ length: 1 + random(4) }, () => pick(NAMES)).join('/') + (random(3) ? '' : '/');
      const expected = ask(theirs, path);
      if (expected === true) ignored++;
      expect(ask(ours, path), JSON.stringify({ lines, path })).toBe(expected);
    }
  }
  expect(ignored).toBeGreaterThan(5_000);
  for (const path of ['', '.', '..', './a', '../a', '/a', 'a//b']) {
    expect(ask(new PathRules().add(['a']), path), path).toBe(ask(ignore().add(['a']), path));
  }
});
