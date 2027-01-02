/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * One-shot daemon client for CLI commands.
 *
 * Makes `spannercg explore` ride the SAME warm state agent sessions use,
 * instead of rebuilding it per invocation: the project's daemon holds the open
 * graph and the built search index, so a CLI call routed through it skips the
 * cold open + full-nodes search-index pump entirely.
 *
 * Protocol: the daemon speaks newline-delimited MCP JSON-RPC on its local
 * socket (the same one `serve --mcp` proxies agent sessions to). This client
 * connects (spawning a daemon first when none is up), performs the minimal
 * handshake, issues ONE tools/call, and disconnects. The daemon stays behind,
 * warm, reaping itself on the normal refcount + idle timeout — so the NEXT
 * call (CLI or agent) starts hot.
 *
 * Failure is always non-fatal to the caller: every miss (no daemon bindable,
 * version mismatch, timeout, protocol surprise) returns `{ ok: false }` and
 * the CLI falls back to its in-process path. A broken daemon never blocks a
 * one-off read.
 */

import * as net from 'net';
import { connectWithHello } from './daemon-hello';
import { ErrorCodes } from './transport';
import { canHostDaemon, getDaemonSocketCandidates } from './daemon-paths';
import { CodeGraphPackageVersion } from './version';
import { keepsIdentity, writerIdentity } from './writer-identity';
import type { PublishReply } from './engine';
import type { SyncResult } from '../extraction';

export interface DaemonToolCallOk {
  ok: true;
  text: string;
  isError: boolean;
  /** Whether this call spawned the daemon (cold) or found one running (warm). */
  spawned: boolean;
}

export interface DaemonToolCallMiss {
  ok: false;
  reason: 'unavailable' | 'timeout' | 'protocol' | 'failed';
  detail: string;
}

type DaemonReply = { ok: true; result: unknown; spawned: boolean } | DaemonToolCallMiss;

export type DaemonToolCallResult = DaemonToolCallOk | DaemonToolCallMiss;

export interface DaemonToolCallOptions {
  /** Injected detached-spawn (the proxy's own; parameterized so this module
   *  stays free of CLI-entry knowledge and tests can fake it). Omitted →
   *  never spawn; only use an already-running daemon. */
  spawnDaemon?: (root: string) => void;
  /** Overall deadline, or 0 for none. Generous by default: the FIRST call on a
   *  large repo legitimately waits for the daemon's open + search-index build. */
  timeoutMs?: number;
  /** Poll cadence while waiting for a just-spawned daemon to bind (matches
   *  the proxy's defaults: 240 × 25ms ≈ 6s). */
  connectRetries?: number;
  connectRetryDelayMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_CONNECT_RETRIES = 240;
const DEFAULT_CONNECT_RETRY_DELAY_MS = 25;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function connectAnyCandidate(root: string): Promise<net.Socket | 'version-mismatch' | null> {
  for (const candidate of getDaemonSocketCandidates(root)) {
    const s = await connectWithHello(candidate);
    if (s === 'version-mismatch') return s; // definitive — do not keep probing
    if (s) return s;
  }
  return null;
}

/**
 * Run one MCP tool call against the project's shared daemon.
 *
 * The handshake is the real MCP sequence (initialize → initialized →
 * tools/call), so the daemon treats the CLI as just another session — same
 * default-project resolution, same cross-repo router as any agent client.
 */
export async function callToolViaDaemon(
  root: string,
  tool: string,
  args: Record<string, unknown>,
  opts: DaemonToolCallOptions = {},
): Promise<DaemonToolCallResult> {
  const reply = await requestDaemon(root, 'tools/call', { name: tool, arguments: args }, opts);
  if (!reply.ok) return reply;
  const result = reply.result as { content?: Array<{ text?: string }>; isError?: boolean } | undefined;
  return { ok: true, text: result?.content?.[0]?.text ?? '', isError: result?.isError === true, spawned: reply.spawned };
}

/** Whether `spannercg sync` may ask a helper, and whether it may start one. A CI
 * job uses a helper that is already running but never leaves one behind. */
export function helperUse(root: string, callerEnv: NodeJS.ProcessEnv): { use: boolean; start: boolean } {
  const set = (v?: string) => !!v && v !== '0' && v.toLowerCase() !== 'false';
  const use = !set(callerEnv.SPANNERCG_NO_DAEMON) && keepsIdentity(callerEnv);
  return { use, start: use && !set(callerEnv.CI) && canHostDaemon(root) };
}

/** Two syncs, one after the other, as one result. */
export function addSync(a: SyncResult, b: SyncResult): SyncResult {
  const again = (b.changedFilePaths ?? []).filter(f => a.changedFilePaths?.includes(f)).length;
  return {
    ...b,
    filesAdded: a.filesAdded + b.filesAdded,
    filesModified: a.filesModified + Math.max(0, b.filesModified - again),
    filesRemoved: a.filesRemoved + b.filesRemoved,
    nodesUpdated: a.nodesUpdated + b.nodesUpdated,
    durationMs: a.durationMs + b.durationMs,
  };
}

/**
 * Sync and publish through the project's daemon. `root` must be a real path.
 *
 * `null` means that the daemon did no part of the work, or died during it, and
 * the command should run it itself. Rerunning an interrupted publication is
 * safe: it is the same recovery as rerunning an interrupted command. A sync the
 * daemon tried and could not finish throws, as it would in the command. There is
 * no deadline, because a daemon that is still working holds the index.
 */
export async function syncViaDaemon(
  root: string,
  options: { noScip?: boolean; storeSource?: boolean; identity?: string },
  opts: DaemonToolCallOptions = {},
): Promise<Exclude<PublishReply, { declined: string }> | null> {
  const reply = await requestDaemon(root, 'spannercg/sync',
    { root, ...options, identity: options.identity ?? writerIdentity() }, { timeoutMs: 0, ...opts });
  if (!reply.ok) {
    if (reply.reason === 'failed') throw new Error(reply.detail);
    return null;
  }
  const result = reply.result as PublishReply;
  if ('declined' in result) return null;
  // The new helper syncs before it answers, and takes this command's changes in.
  return reply.spawned && result.startup ? { ...result, sync: addSync(result.startup, result.sync) } : result;
}

async function requestDaemon(
  root: string,
  method: string,
  params: Record<string, unknown>,
  opts: DaemonToolCallOptions,
): Promise<DaemonReply> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = opts.connectRetries ?? DEFAULT_CONNECT_RETRIES;
  const retryDelay = opts.connectRetryDelayMs ?? DEFAULT_CONNECT_RETRY_DELAY_MS;

  // ── connect (or spawn, then poll for the bind) ──
  let spawned = false;
  let socket = await connectAnyCandidate(root);
  if (socket === 'version-mismatch') {
    return { ok: false, reason: 'unavailable', detail: 'a daemon is running but on a different version' };
  }
  if (!socket && opts.spawnDaemon) {
    try {
      opts.spawnDaemon(root);
    } catch (err) {
      return { ok: false, reason: 'unavailable', detail: err instanceof Error ? err.message : String(err) };
    }
    spawned = true;
    for (let i = 0; i < retries && !socket; i++) {
      await sleep(retryDelay);
      const s = await connectAnyCandidate(root);
      if (s === 'version-mismatch') {
        return { ok: false, reason: 'unavailable', detail: 'a daemon is running but on a different version' };
      }
      socket = s;
    }
  }
  if (!socket) {
    return { ok: false, reason: 'unavailable', detail: 'no daemon socket became reachable' };
  }

  // ── one-shot JSON-RPC conversation ──
  const sock = socket;
  return await new Promise<DaemonReply>((resolve) => {
    let buffer = '';
    let done = false;
    const finish = (r: DaemonReply): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* closing anyway */ }
      resolve(r);
    };
    const timer = timeoutMs <= 0 ? undefined : setTimeout(
      () => finish({ ok: false, reason: 'timeout', detail: `no response within ${timeoutMs}ms` }),
      timeoutMs,
    );
    timer?.unref?.();

    const send = (obj: Record<string, unknown>): void => {
      try {
        sock.write(JSON.stringify(obj) + '\n');
      } catch (err) {
        finish({ ok: false, reason: 'protocol', detail: err instanceof Error ? err.message : String(err) });
      }
    };

    sock.on('close', () => finish({ ok: false, reason: 'protocol', detail: 'daemon closed the connection mid-call' }));
    sock.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg: { id?: unknown; result?: unknown; error?: { code?: number; message?: string } };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue; // stray notification / noise — not for us
        }
        if (msg.id === 1) {
          // initialize answered — declare ready, then fire the actual call.
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method, params });
        } else if (msg.id === 2) {
          if (msg.error) {
            const failed = msg.error.code === ErrorCodes.InternalError;
            finish({ ok: false, reason: failed ? 'failed' : 'protocol', detail: msg.error.message ?? 'call failed' });
            return;
          }
          finish({ ok: true, result: msg.result, spawned });
          return;
        }
        // Anything else (other ids, notifications) — ignore.
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'spannercg-cli', version: CodeGraphPackageVersion },
      },
    });
  });
}
