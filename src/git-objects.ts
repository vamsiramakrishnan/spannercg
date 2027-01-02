/**
 * Copyright 2026 Google LLC
 * Use of this source code is governed by the MIT license in LICENSE.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { inflateSync } from 'node:zlib';

export type TreeChange = { path: string; before: string; after: string; from: string; to: string };
type Entry = { name: string; key: Buffer; mode: string; id: string };
type Found = { type: string; data: Buffer };
type Pack = { idx: number; pack: number; fanout: Buffer; count: number; size: number };

const absent = '000000', none = '0'.repeat(40);
const types = ['', 'commit', 'tree', 'blob', 'tag'];
const MAX_OBJECT = 128 << 20;

/** Beyond this a scan costs more than the process it replaces. */
const MAX_PACKED_REFS = 4 << 20;

/** The Git folder of a work tree, and the one it shares with other work trees. */
function folders(root: string): { own: string; common: string } | undefined {
  let own = path.join(root, '.git');
  if (fs.statSync(own).isFile()) {
    const link = /^gitdir: (.+?)\r?\n?$/.exec(fs.readFileSync(own, 'utf8'));
    if (!link) return;
    own = path.resolve(root, link[1]!);
  }
  const common = path.join(own, 'commondir');
  return { own, common: fs.existsSync(common) ? path.resolve(own, fs.readFileSync(common, 'utf8').trim()) : own };
}

/** Whether Git would open this repository, and as the plain kind read here. Any doubt is a no. */
function isPlain(common: string): boolean {
  if (!['objects', 'refs'].every(d => fs.statSync(path.join(common, d)).isDirectory())) return false;
  return fs.readFileSync(path.join(common, 'config'), 'utf8').split(/\r?\n/).every(line => {
    const format = /^\s*repositoryformatversion\b(.*)$/i.exec(line);
    if (format) return /^\s*=\s*[01]\s*$/.test(format[1]!);
    return !/^\s*\[extensions/i.test(line) &&
      /^\s*(|[#;].*|\[[\w.-]+( "[^"\\]*")?\]|[A-Za-z][\w-]*\s*(=[^"\\]*)?)$/.test(line);
  });
}

/** Local object storage, without a process per lookup. This is an accelerator:
 * any object that is absent, unsupported or fails its own SHA-1 throws, and the
 * caller asks Git instead. Apart from HEAD it never reads refs, and never
 * applies configuration, filters, replacements or a remote. Descriptors live only for the duration of one call. */
export class GitObjects {
  private packs?: string[];
  private readonly open = new Map<string, Pack>();

  private constructor(private readonly dirs: string[], private readonly common: string) {}

  static at(root: string): GitObjects | undefined {
    // Hooks and wrappers can point Git at different storage for this process.
    for (const k of ['GIT_DIR','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
      if (process.env[k] !== undefined) return;
    }
    try {
      const dir = folders(root)?.common;
      if (!dir) return;
      if (/objectformat/i.test(fs.readFileSync(path.join(dir, 'config'), 'utf8'))) return;
      const dirs: string[] = [];
      const visit = (objects: string, depth: number) => {
        if (depth > 5 || dirs.includes(objects)) return;
        dirs.push(objects);
        const file = path.join(objects, 'info', 'alternates');
        if (!fs.existsSync(file)) return;
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
          if (!line || line.startsWith('#')) continue;
          if (line.startsWith('"')) throw Error('Quoted alternate');
          visit(path.resolve(objects, line), depth + 1);
        }
      };
      visit(path.join(dir, 'objects'), 0);
      return new GitObjects(dirs, dir);
    } catch { return; }
  }

  /** The commit checked out at the root of a work tree. Undefined leaves the answer to Git. */
  static head(root: string): string | undefined {
    // Only these can name another HEAD. Editors and hooks set many others.
    if (Object.keys(process.env).some(k => /^GIT_(DIR|COMMON_DIR|WORK_TREE|REF.*)$/.test(k))) return;
    try {
      const at = folders(root);
      // Git does not trust a repository of someone else.
      if (!at || process.getuid && [root, at.own].some(p => fs.statSync(p).uid !== process.getuid!())) return;
      if (!isPlain(at.common) || fs.existsSync(path.join(at.common, 'reftable'))) return;
      const id = /^[0-9a-f]{40}$/, head = fs.readFileSync(path.join(at.own, 'HEAD'), 'utf8').trim();
      if (id.test(head)) return head;
      const ref = /^ref: (refs\/heads\/[\w./-]+)$/.exec(head)?.[1];
      if (!ref || ref.includes('..')) return;
      try {
        const loose = fs.readFileSync(path.join(at.common, ref), 'utf8').trim();
        return id.test(loose) ? loose : undefined;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return;
      }
      // Git removes a loose ref only once it is packed.
      const packed = path.join(at.common, 'packed-refs');
      if (fs.statSync(packed).size > MAX_PACKED_REFS) return;
      const line = fs.readFileSync(packed, 'utf8').split('\n').find(l => l.slice(41) === ref);
      return line && id.test(line.slice(0, 40)) ? line.slice(0, 40) : undefined;
    } catch { return; }
  }

  /** Contents in request order. */
  blobs(ids: readonly string[]): Buffer[] {
    return this.session(() => ids.map(id => this.expect(id, 'blob')));
  }

  /** The peeled commit itself. Tags and abbreviations belong to Git. */
  hasCommit(id: string): boolean {
    return this.session(() => !!this.commit(id));
  }

  /** Raw recursive entries without rename detection, in Git's tree order. */
  diff(from: string, to: string): TreeChange[] {
    return this.session(() => {
      const out: TreeChange[] = [];
      this.compare(this.commit(from).tree, this.commit(to).tree, '', out);
      return out;
    });
  }

  /** True only on a path within the bounded walk. Undefined leaves the answer to Git.
   * Commits still name parents which a shallow boundary, graft or replacement
   * hides from Git. Follow only the ancestry that Git itself would report. */
  isAncestor(old: string, tip: string, limit = 64): true | undefined {
    if (this.rewritten()) return;
    let shallow = new Set<string>();
    try { shallow = new Set(fs.readFileSync(path.join(this.common, 'shallow'), 'utf8').split('\n')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    return this.session(() => {
      this.commit(old); // A boundary object missing here is unknown ancestry.
      const seen = new Set([tip]);
      for (const id of seen) {
        if (id === old) return true;
        if (seen.size > limit) return;
        if (!shallow.has(id)) for (const p of this.commit(id).parents) seen.add(p);
      }
      return;
    });
  }

  /** Whether Git might present other parents than a commit records. */
  private rewritten(): boolean {
    if (process.env.GIT_GRAFT_FILE !== undefined || process.env.GIT_REPLACE_REF_BASE !== undefined ||
        process.env.GIT_SHALLOW_FILE !== undefined) return true;
    // Reftable stores all refs in one place, where a replacement is not visible.
    if (['info/grafts', 'refs/replace', 'reftable'].some(p => fs.existsSync(path.join(this.common, p)))) return true;
    try {
      const refs = path.join(this.common, 'packed-refs');
      return fs.statSync(refs).size > MAX_PACKED_REFS || fs.readFileSync(refs).includes(' refs/replace/');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw e;
    }
  }

  private session<T>(work: () => T): T {
    try { return work(); }
    finally {
      for (const p of this.open.values()) { fs.closeSync(p.idx); fs.closeSync(p.pack); }
      this.open.clear();
    }
  }

  private commit(id: string) {
    const text = this.expect(id, 'commit').toString('latin1');
    const head = text.slice(0, text.indexOf('\n\n') < 0 ? undefined : text.indexOf('\n\n')).split('\n');
    const tree = /^tree ([0-9a-f]{40})$/.exec(head[0] ?? '')?.[1];
    if (!tree) throw Error('Malformed commit');
    const parents: string[] = [];
    for (let i = 1; head[i]?.startsWith('parent '); i++) parents.push(head[i]!.slice(7));
    return { tree, parents };
  }

  private tree(id: string): Entry[] {
    const data = this.expect(id, 'tree'), out: Entry[] = [];
    const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    for (let at = 0; at < data.length;) {
      const space = data.indexOf(32, at), end = data.indexOf(0, space);
      if (space < 0 || end < 0 || end + 21 > data.length) throw Error('Malformed tree');
      const bits = parseInt(data.toString('latin1', at, space), 8), kind = bits & 0o170000;
      // Historic trees can hold group-writable modes. Git reports them canonically.
      const mode = kind === 0o100000 ? (bits & 0o100 ? '100755' : '100644')
        : kind === 0o040000 ? '040000' : kind === 0o120000 ? '120000' : '160000';
      const raw = data.subarray(space + 1, end);
      out.push({ name: utf8.decode(raw), mode, id: data.toString('hex', end + 1, end + 21),
        key: mode === '040000' ? Buffer.concat([raw, Buffer.from('/')]) : raw });
      at = end + 21;
    }
    return out;
  }

  private compare(a: string | undefined, b: string | undefined, prefix: string, out: TreeChange[]): void {
    if (a === b) return;
    const left = a ? this.tree(a) : [], right = b ? this.tree(b) : [];
    const emit = (x?: Entry, y?: Entry) => {
      const name = prefix + (x ?? y)!.name;
      if ((x ?? y)!.mode === '040000') this.compare(x?.id, y?.id, name + '/', out);
      else out.push({ path: name, before: x?.mode ?? absent, after: y?.mode ?? absent, from: x?.id ?? none, to: y?.id ?? none });
    };
    let i = 0, j = 0;
    while (i < left.length || j < right.length) {
      const x = left[i], y = right[j];
      const order = !x ? 1 : !y ? -1 : Buffer.compare(x.key, y.key);
      if (order < 0) { emit(x); i++; }
      else if (order > 0) { emit(undefined, y); j++; }
      else {
        if (x!.id !== y!.id || x!.mode !== y!.mode) emit(x, y);
        i++; j++;
      }
    }
  }

  private expect(id: string, type: string): Buffer {
    if (!/^[0-9a-f]{40}$/.test(id)) throw Error('Unsupported object name');
    const found = this.loose(id) ?? this.packed(id);
    if (!found || found.type !== type) throw Error('Unavailable Git object ' + id);
    const actual = createHash('sha1').update(`${type} ${found.data.length}\0`).update(found.data).digest('hex');
    if (actual !== id) throw Error('Git object digest mismatch ' + id);
    return found.data;
  }

  private loose(id: string): Found | undefined {
    for (const dir of this.dirs) {
      let bytes: Buffer;
      try { bytes = fs.readFileSync(path.join(dir, id.slice(0, 2), id.slice(2))); }
      catch { continue; }
      const data = inflateSync(bytes, { maxOutputLength: MAX_OBJECT }), end = data.indexOf(0);
      return { type: data.toString('latin1', 0, data.indexOf(32)), data: data.subarray(end + 1) };
    }
    return;
  }

  private packed(id: string): Found | undefined {
    const key = Buffer.from(id, 'hex');
    // A fetch or repack can replace the inventory of a long-lived writer.
    for (const fresh of this.packs ? [false, true] : [true]) {
      if (fresh) this.packs = this.dirs.flatMap(d => {
        try { return fs.readdirSync(path.join(d, 'pack')).filter(f => f.endsWith('.idx')).map(f => path.join(d, 'pack', f.slice(0, -4))); }
        catch { return []; }
      });
      for (const [i, name] of this.packs!.entries()) {
        let pack: Pack;
        try { pack = this.attach(name); } catch (e) { if (!fresh) continue; throw e; }
        const at = this.locate(pack, key);
        if (at === undefined) continue;
        // Consecutive lookups usually share a pack.
        if (i) { this.packs!.splice(i, 1); this.packs!.unshift(name); }
        return this.object(pack, at);
      }
    }
    return;
  }

  private attach(name: string): Pack {
    const hit = this.open.get(name);
    if (hit) return hit;
    const idx = fs.openSync(name + '.idx', 'r');
    let pack: number;
    try { pack = fs.openSync(name + '.pack', 'r'); } catch (e) { fs.closeSync(idx); throw e; }
    const fanout = Buffer.alloc(1032);
    const value = { idx, pack, fanout, count: 0, size: fs.fstatSync(pack).size };
    this.open.set(name, value);
    this.read(idx, fanout, 0);
    if (fanout.readUInt32BE(0) !== 0xff744f63 || fanout.readUInt32BE(4) !== 2) throw Error('Unsupported pack index');
    value.count = fanout.readUInt32BE(1028);
    return value;
  }

  private read(fd: number, into: Buffer, at: number) {
    for (let done = 0; done < into.length;) {
      const n = fs.readSync(fd, into, done, into.length - done, at + done);
      if (!n) throw Error('Truncated Git storage');
      done += n;
    }
    return into;
  }

  private locate({ idx, fanout, count }: Pack, key: Buffer): number | undefined {
    const first = key[0]!;
    let low = first ? fanout.readUInt32BE(8 + 4 * (first - 1)) : 0, high = fanout.readUInt32BE(8 + 4 * first);
    const names = 1032, page = Buffer.alloc(20);
    while (low < high) {
      const mid = (low + high) >>> 1;
      const order = Buffer.compare(this.read(idx, page, names + 20 * mid), key);
      if (!order) {
        const word = Buffer.alloc(8), offsets = names + 24 * count;
        const at = this.read(idx, word.subarray(0, 4), offsets + 4 * mid).readUInt32BE(0);
        return at < 2 ** 31 ? at : Number(this.read(idx, word, offsets + 4 * count + 8 * (at - 2 ** 31)).readBigUInt64BE(0));
      }
      if (order < 0) low = mid + 1; else high = mid;
    }
    return;
  }

  private object(pack: Pack, start: number): Found {
    const deltas: Buffer[] = [];
    let at = start;
    for (;;) {
      const head = Buffer.alloc(Math.min(64, pack.size - at));
      this.read(pack.pack, head, at);
      let i = 0, byte = head[i++]!, size = byte & 15, scale = 16;
      const kind = (byte >> 4) & 7;
      while (byte & 128) { byte = head[i++]!; size += (byte & 127) * scale; scale *= 128; }
      if (size > MAX_OBJECT || deltas.length > 4096) throw Error('Unsupported pack entry');
      let base: number | string | undefined;
      if (kind === 6) {
        byte = head[i++]!;
        let back = byte & 127;
        while (byte & 128) { byte = head[i++]!; back = (back + 1) * 128 + (byte & 127); }
        base = at - back;
        if (back <= 0 || base < 12) throw Error('Malformed delta base');
      } else if (kind === 7) { base = head.toString('hex', i, i + 20); i += 20; }
      else if (!types[kind]) throw Error('Unsupported pack entry');
      const data = this.inflate(pack, at + i, size);
      if (base === undefined) return { type: types[kind]!, data: deltas.reduceRight(patch, data) };
      deltas.push(data);
      if (typeof base === 'string') {
        // Thin storage may keep the base in another pack or as a loose object.
        const other = this.loose(base) ?? this.packed(base);
        if (!other) throw Error('Missing delta base');
        return { type: other.type, data: deltas.reduceRight(patch, other.data) };
      }
      at = base;
    }
  }

  private inflate(pack: Pack, at: number, size: number): Buffer {
    // zlib stops at the end of its stream. Allow for incompressible input.
    const room = Math.min(pack.size - at, size + (size >> 8) + 128);
    const data = inflateSync(this.read(pack.pack, Buffer.allocUnsafe(room), at), { maxOutputLength: Math.max(size, 1) });
    if (data.length !== size) throw Error('Truncated pack entry');
    return data;
  }
}

function patch(base: Buffer, delta: Buffer): Buffer {
  let at = 0;
  const varint = () => {
    let value = 0, scale = 1, byte: number;
    do { byte = delta[at++]!; value += (byte & 127) * scale; scale *= 128; } while (byte & 128);
    return value;
  };
  if (varint() !== base.length) throw Error('Delta base length mismatch');
  const size = varint();
  if (size > MAX_OBJECT) throw Error('Unsupported delta');
  const out = Buffer.allocUnsafe(size);
  let to = 0;
  while (at < delta.length) {
    const op = delta[at++]!;
    if (op & 128) {
      let from = 0, n = 0;
      for (let i = 0; i < 4; i++) if (op & (1 << i)) from += delta[at++]! * 2 ** (8 * i);
      for (let i = 0; i < 3; i++) if (op & (16 << i)) n += delta[at++]! * 2 ** (8 * i);
      n ||= 65536;
      if (from + n > base.length || to + n > size) throw Error('Malformed delta copy');
      base.copy(out, to, from, from + n);
      to += n;
    } else {
      if (!op || at + op > delta.length || to + op > size) throw Error('Malformed delta insert');
      delta.copy(out, to, at, at + op);
      at += op; to += op;
    }
  }
  if (to !== size) throw Error('Truncated delta');
  return out;
}
