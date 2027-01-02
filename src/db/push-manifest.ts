/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { FileBundle, PushDiff } from './spanner-push';
import type { SqliteDatabase } from './sqlite-adapter';
import { computeFingerprint, extractorVersion, MAX_MANIFEST_PATHS, sqliteRowToEdge, sqliteRowToNode, sqliteRowToRef } from './spanner-push';
import { tlog } from '../ui/timing-log';

// Edges serialize seven fields, unresolved references nine. Any non-edge
// or pre-existing journal marker disqualifies the entire caller.
export type FanInDelta = { path: string; n: number; fields: number; id: string; target: string | null };

interface Publication {
  target: string;
  jobId: string;
  epoch: number;
  targetSha: string | null;
  priorSha: string | null;
  priorJob: string | null;
  git?: boolean;
}

// What the publication of one file is made of, in the order it is read.
const IMAGE = {
  file: 'content_hash language size errors scip_doc_hash node_count modified_at indexed_at',
  nodes: 'id kind name qualified_name language start_line end_line start_column end_column docstring signature visibility is_exported is_async is_static is_abstract decorators type_parameters return_type',
  edges: 'source target kind line col provenance metadata',
  refs: 'from_node_id reference_name reference_kind line col candidates language status name_tail',
};
const cells = (alias: string, columns: string) => columns.split(' ').map(c => `${alias}.${c}`).join(',');
type Image = { path: string; file: string | null; nodes: string | null; edges: string | null; refs: string | null };

const ownRow = (path: string) => `(SELECT json_array(${cells('f', IMAGE.file)}) FROM files f WHERE f.path=${path})`;
const imageOf = (path: string, file = ownRow(path)) => ({
  file,
  nodes: `(SELECT json_group_array(json_array(${cells('n', IMAGE.nodes)}))
    FROM (SELECT * FROM nodes WHERE file_path=${path} ORDER BY rowid) n)`,
  edges: `(SELECT json_group_array(json_array(${cells('e', IMAGE.edges)}))
    FROM nodes n CROSS JOIN edges e ON e.source=n.id WHERE n.file_path=${path})`,
  refs: `(SELECT json_group_array(json_array(${cells('r', IMAGE.refs)}))
    FROM (SELECT * FROM unresolved_refs WHERE file_path=${path} ORDER BY id) r)`,
});

/**
 * An undo log. Right before the first change to any row of a file, SQLite
 * saves all the rows of that file as they were last published. Every writer
 * of this database is covered, and nothing needs to be read back from
 * Spanner to learn what a change replaces. Empty rows mean that the base is
 * unknown.
 */
const undoTriggers: Record<string, string> = (() => {
  const triggers: Record<string, string> = {};
  const add = (name: string, when: string, owners: string[], image = imageOf('o.path')) => {
    triggers[name] = `CREATE TRIGGER ${name} ${when} BEGIN ${owners.map(owner =>
      `INSERT INTO push_net(path,gen,file,nodes,edges,refs) SELECT o.path,'',${Object.values(image).join(',')}
      FROM (SELECT ${owner} AS path) o WHERE o.path<>'' AND NOT EXISTS(SELECT 1 FROM push_net WHERE path=o.path AND gen='');`).join(' ')} END`;
  };
  const owner = { nodes: (r: string) => `${r}.file_path`, unresolved_refs: (r: string) => `${r}.file_path`,
    edges: (r: string) => `(SELECT file_path FROM nodes WHERE id=${r}.source)` };
  for (const [table, of] of Object.entries(owner)) {
    add(`push_net_${table}_INSERT`, `BEFORE INSERT ON ${table}`, [of('NEW')]);
    add(`push_net_${table}_UPDATE`, `BEFORE UPDATE ON ${table}`, [of('OLD'), of('NEW')]);
    add(`push_net_${table}_DELETE`, `BEFORE DELETE ON ${table}`, [of('OLD')]);
  }
  // An upsert fires BEFORE INSERT even if it then updates. Only a new file
  // gets here, and it had no row.
  add('push_insert', 'AFTER INSERT ON files', ['NEW.path'], imageOf('o.path', 'NULL'));
  add('push_update', `BEFORE UPDATE ON files WHEN ${['path', ...IMAGE.file.split(' ').slice(0, 5)]
    .map(c => `NEW.${c} IS NOT OLD.${c}`).join(' OR ')}`, ['OLD.path', 'NEW.path']);
  add('push_delete', 'BEFORE DELETE ON files', ['OLD.path']);
  return triggers;
})();

/** Returns whether every change since the last publication was recorded. */
function installUndoLog(db: SqliteDatabase): boolean {
  const installed = new Map<string, string>(db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name GLOB 'push_*'")
    .all().map(r => [r.name, r.sql]));
  const names = Object.keys(undoTriggers);
  const logged = db.prepare("SELECT count(*) AS n FROM pragma_table_info('push_net') WHERE name='gen'").get().n === 1;
  if (logged && installed.size === names.length && names.every(n => installed.get(n) === undoTriggers[n])) return true;
  const graph = names.filter(n => n.startsWith('push_net_'));
  const missed = !logged || graph.some(n => installed.get(n) !== undoTriggers[n]);
  const upgrade = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='push_manifest'").get();
  db.exec(`
    SELECT scip_doc_hash FROM files LIMIT 0;
    CREATE TABLE IF NOT EXISTS push_manifest(path TEXT PRIMARY KEY, token TEXT) WITHOUT ROWID;
    ${[...installed.keys()].map(n => `DROP TRIGGER "${n}";`).join('\n')}
    ${logged ? '' : 'DROP TABLE IF EXISTS push_net;'}
    CREATE TABLE IF NOT EXISTS push_net(path TEXT, gen TEXT, file TEXT, nodes TEXT, edges TEXT, refs TEXT, PRIMARY KEY(path,gen));
    ${Object.values(undoTriggers).join(';\n')};
  `);
  // A missing graph trigger can lose changes with identical source hashes.
  // Replay all owners once, also on upgrade from an older journal.
  if (upgrade && missed) db.exec(`DELETE FROM push_net;
    INSERT INTO push_net(path,gen) SELECT path,'' FROM files WHERE path<>'';`);
  return false;
}

/** Compare each touched file with its image. Changes that cancelled out vanish. */
function pendingChanges(db: SqliteDatabase): { paths: string[]; owners: string[]; fanIn: FanInDelta[] } {
  const paths: string[] = [], owners: string[] = [], fanIn: FanInDelta[] = [];
  // The oldest image is the base. A later one began during an unfinished job.
  const base = db.prepare("SELECT path,file,nodes,edges,refs FROM push_net WHERE path=? ORDER BY gen='' LIMIT 1");
  const read = db.prepare(`SELECT ${Object.entries(imageOf('o.path')).map(([name, sql]) => `${sql} AS ${name}`).join(',')}
    FROM (SELECT ? AS path) o`);
  // Its image may be older than what that job published. Only the database can tell.
  const abandoned = db.prepare("SELECT 1 FROM push_net WHERE path=? AND gen<>''");
  const drop = db.prepare('DELETE FROM push_net WHERE path=?');
  const fileOf = db.prepare('SELECT file_path FROM nodes WHERE id=?');
  const rows = (json: string) => (JSON.parse(json) as unknown[]).map(r => JSON.stringify(r)).sort();
  for (const {path} of db.prepare('SELECT DISTINCT path FROM push_net ORDER BY path').all()) {
    const was = base.get(path) as Image;
    if (was.nodes === null || abandoned.get(path)) { paths.push(path); owners.push(path); continue; }
    const now = read.get(path) as Image;
    const [a, b] = [was.file, now.file].map(f => f === null ? [] : JSON.parse(f) as unknown[]);
    const differs = (from: number, to: number) => a!.slice(from, to).some((v, i) => v !== b![from + i]) || !a!.length !== !b!.length;
    const source = differs(0, 1) || differs(4, 5), facts = differs(1, 4);
    const graph = was.nodes !== now.nodes || was.refs !== now.refs;
    const [before, after] = was.edges === now.edges ? [[], []] : [rows(was.edges!), rows(now.edges!)];
    const edges = before.length !== after.length || before.some((r, i) => r !== after[i]);
    if (!source && !facts && !graph && !edges) { drop.run(path); continue; }
    paths.push(path);
    if (facts || graph || edges) owners.push(path);
    if (source || facts || was.nodes !== now.nodes) continue;
    const delta = (from: string[], to: string[], n: number) => {
      const others = new Set(to);
      for (const row of from) if (!others.has(row)) {
        const id = (JSON.parse(row) as string[])[1]!;
        fanIn.push({ path, n, fields: 7, id, target: fileOf.get(id)?.file_path ?? null });
      }
    };
    delta(before, after, -1);
    delta(after, before, 1);
    if (was.refs !== now.refs) fanIn.push({ path, n: 1, fields: 9, id: '', target: null });
  }
  return { paths, owners, fanIn };
}

function imageBundle(image: Image, extractorVersion: string): FileBundle | null {
  if (!image.file) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (json: string, columns: string): Record<string, any>[] => JSON.parse(json).map((row: unknown[]) =>
    Object.fromEntries(columns.split(' ').map((name, i) => [name, row[i]])));
  const [f] = rows(`[${image.file}]`, IMAGE.file) as [Record<string, any>];
  return {
    file: { path: image.path, contentHash: f.content_hash, language: f.language, size: f.size, modifiedAt: f.modified_at,
      indexedAt: f.indexed_at, nodeCount: f.node_count, errors: f.errors ? JSON.parse(f.errors) : undefined,
      scipDocHash: f.scip_doc_hash ?? undefined, extractorVersion },
    nodes: rows(image.nodes!, IMAGE.nodes).map(n => sqliteRowToNode({ ...n, file_path: image.path })),
    edges: rows(image.edges!, IMAGE.edges).map(sqliteRowToEdge),
    refs: rows(image.refs!, IMAGE.refs).map(r => sqliteRowToRef({ ...r, file_path: image.path })) as unknown as FileBundle['refs'],
  };
}

/** The last publication this clone completed, for a matching target and format. */
export function checkpoint(db: SqliteDatabase, target: string): { epoch: number; sha: string | null; job: string } | undefined {
  try {
    const token = JSON.parse(db.prepare("SELECT token FROM push_manifest WHERE path=''").get()?.token ?? 'null');
    if (!Array.isArray(token) || token[0] !== target || typeof token[4] !== 'string') return;
    return { epoch: token[2], sha: token[3], job: token[4] };
  } catch { return; } // No journal yet, or an unfinished job.
}

/** Speculation only. beginPushManifest must match the entire token and
 * the graph transaction must independently verify the job and epoch. */
export function checkpointJob(db: SqliteDatabase): string | null {
  try {
    const token = db.prepare("SELECT token FROM push_manifest WHERE path=''").get()?.token;
    const checkpoint = token && JSON.parse(token);
    return Array.isArray(checkpoint) && typeof checkpoint[4] === 'string' ? checkpoint[4] : null;
  } catch { return null; } // New, rotated or damaged journal.
}

/**
 * Journal SQLite changes. Sync can edit the same HEAD, omit
 * ignored files, or replace just a SCIP document. A missing checkpoint,
 * unknown ancestry, another writer or an interrupted push means full diff.
 * The empty path (never a file) holds the checkpoint for this clone only.
 */
export function beginPushManifest(db: SqliteDatabase, pub: Publication): {
  paths?: string[];
  owners?: string[];
  fanIn?: FanInDelta[];
  bind?: (diff: PushDiff) => void;
  /** Images of the given files as last published. Undefined if one is unknown. */
  bases?: (paths: readonly string[]) => Map<string, FileBundle | null> | undefined;
  /** The entries that differ from those of the last publication. */
  unpublished?: (entries: Record<string, string>) => Record<string, string>;
  /** Undo the rotation. Only for a job that has sent nothing to the graph. */
  restore?: () => void;
  /** `snapshot`: all that was sent was read in the transaction of this rotation. */
  commit?: (entries?: Record<string, string>, snapshot?: boolean) => void;
} {
  const version = extractorVersion();
  // A receipt format upgrade must also invalidate the local checkpoint.
  const format = computeFingerprint('', version, 'scip');
  const key = (epoch: number, sha: string | null, job: string | null) =>
    JSON.stringify([pub.target, format, epoch, sha, job]);
  try {
    return db.transaction(() => {
      const ready = installUndoLog(db);
      const prior = db.prepare("SELECT token FROM push_manifest WHERE path=''").get()?.token;
      const changes = pendingChanges(db);
      let paths: string[] | undefined;
      // Without a checkout there is no revision to order. The job and epoch
      // alone identify what this clone published last.
      if (ready && version && pub.priorJob && !pub.targetSha === !pub.priorSha &&
          prior === key(pub.epoch - 1, pub.priorSha, pub.priorJob) && changes.paths.length <= MAX_MANIFEST_PATHS) {
        paths = changes.paths;
      }
      // Rotate before the first RPC. Writes during publication belong to the
      // next diff. Never promote an abandoned job or overwrite a successor.
      // An image survives the rotation only as the base of this very job.
      db.exec("DELETE FROM push_net WHERE gen<>'' AND path IN (SELECT path FROM push_net WHERE gen='')");
      db.prepare(paths ? 'UPDATE push_net SET gen=?' : 'UPDATE push_net SET gen=?, file=NULL, nodes=NULL, edges=NULL, refs=NULL').run(pub.jobId);
      db.exec('DELETE FROM push_manifest');
      db.prepare("INSERT INTO push_manifest VALUES('', ?)").run(pub.jobId);
      db.exec('CREATE TABLE IF NOT EXISTS push_metadata(key TEXT PRIMARY KEY, digest BLOB) WITHOUT ROWID');
      const digestOf = (value: string) => createHash('sha256').update(value).digest();
      const published = new Map<string, Uint8Array>(paths
        ? db.prepare('SELECT key,digest FROM push_metadata').all().map(r => [r.key, r.digest]) : []);
      // Keep the exact rows sent, never a later view of mutable SQLite.
      // The marker for this job is still uncommitted. A crash, stale writer
      // or missing entry makes the next writer read the authoritative rows.
      if (pub.git) {
        db.exec('CREATE TABLE IF NOT EXISTS push_images(path TEXT PRIMARY KEY, payload BLOB, digest TEXT)');
        if (!paths) db.exec('DELETE FROM push_images');
      }
      let saveImages: (() => void) | undefined;
      const bind = (diff: PushDiff) => {
        if (!pub.git) return;
        const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
        const read = db.prepare('SELECT payload,digest FROM push_images WHERE path=? AND length(payload)<=524288');
        if (paths && diff.paths) diff.prior = keys => {
          const prior: FileBundle[] = [];
          let bytes = 0;
          try {
            for (const key of keys) {
              const row = read.get(key);
              if (!row || digest(row.payload) !== row.digest) return;
              const json = inflateRawSync(row.payload, {maxOutputLength: 16 << 20});
              if ((bytes += json.length) > (32 << 20)) return;
              const image = JSON.parse(json.toString());
              if (image.file.path !== key) return;
              prior.push(image);
            }
            return prior;
          } catch { return; }
        };
        const staged = new Map<string, Buffer>();
        let bytes = 0;
        diff.stage = bundles => {
          for (const b of bundles) {
            if (bytes >= (16 << 20) || staged.size >= 256) break;
            if (b.nodes.length + b.refs.length + b.edges.length > 65_536) continue;
            const json = JSON.stringify(b);
            if (Buffer.byteLength(json) > (16 << 20)) continue;
            const data = deflateRawSync(json, {level: 1});
            if (data.length > 512 * 1024 || bytes + data.length > (16 << 20)) continue;
            staged.set(b.file.path, data);
            bytes += data.length;
          }
        };
        saveImages = () => {
          // Evict every touched owner, even when the fallback restored it
          // without a full upload. Missing images cost reads, never guesses.
          const drop = db.prepare('DELETE FROM push_images WHERE path=?');
          if (paths && !diff.paths) db.exec('DELETE FROM push_images');
          if (diff.paths) for (const path of [...diff.allChanged, ...diff.removed]) drop.run(path);
          const put = db.prepare('INSERT OR REPLACE INTO push_images VALUES(?,?,?)');
          for (const [path, data] of staged) put.run(path, data, digest(data));
          db.exec('DELETE FROM push_images WHERE rowid IN (SELECT rowid FROM push_images ORDER BY rowid DESC LIMIT -1 OFFSET 256)');
        };
      };
      const commit = (entries: Record<string, string> = {}, snapshot = false) => {
        try {
          db.transaction(() => {
            // A concurrent change and revert can sum to zero even when the
            // publisher saw the intermediate value. Replay all such owners,
            // unless it could not see them.
            const saved = db.prepare("UPDATE push_manifest SET token=? WHERE path='' AND token=?")
              .run(key(pub.epoch, pub.targetSha, pub.jobId), pub.jobId);
            if (!saved.changes) return;
            saveImages?.();
            if (!snapshot) db.exec("UPDATE push_net SET file=NULL, nodes=NULL, edges=NULL, refs=NULL WHERE gen=''");
            db.prepare('DELETE FROM push_net WHERE gen=?').run(pub.jobId);
            if (!paths) db.exec('DELETE FROM push_metadata');
            const put = db.prepare('INSERT OR REPLACE INTO push_metadata VALUES(?,?)');
            for (const [k, v] of Object.entries(entries)) put.run(k, digestOf(v));
          })();
        } catch { tlog('[push-timing] local checkpoint unavailable; next push will reconcile'); }
      };
      const image = db.prepare('SELECT path,file,nodes,edges,refs FROM push_net WHERE path=? AND gen=?');
      const bases = (keys: readonly string[]) => {
        const found = new Map<string, FileBundle | null>();
        for (const key of keys) {
          const row = image.get(key, pub.jobId) as Image | undefined;
          if (row?.nodes == null) return;
          found.set(key, imageBundle(row, version));
        }
        return found;
      };
      const unpublished = (entries: Record<string, string>) => Object.fromEntries(Object.entries(entries)
        .filter(([k, v]) => !published.has(k) || digestOf(v).compare(published.get(k)!)));
      const restore = () => db.transaction(() => {
        if (!db.prepare("UPDATE push_manifest SET token=? WHERE path='' AND token=?").run(prior, pub.jobId).changes) return;
        // The older image is the one that matches the restored checkpoint.
        db.prepare("DELETE FROM push_net WHERE gen='' AND path IN (SELECT path FROM push_net WHERE gen=?)").run(pub.jobId);
        db.prepare("UPDATE push_net SET gen='' WHERE gen=?").run(pub.jobId);
      })();
      return { paths, owners: changes.owners, bind, commit, ...(paths && { bases, unpublished, restore }),
        fanIn: paths && changes.fanIn.length <= MAX_MANIFEST_PATHS ? changes.fanIn : undefined };
    })();
  } catch {
    tlog('[push-timing] change journal unavailable; using full reconciliation');
    return {};
  }
}
