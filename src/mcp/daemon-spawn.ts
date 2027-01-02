/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import { spawn, type StdioOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { HOST_PPID_ENV, buildRelaunchArgv } from '../extraction/wasm-runtime-flags';
import { getDaemonLogPath } from './daemon-paths';

/**
 * Env var that marks a process as the *detached daemon* itself (set by
 * {@link spawnDetachedDaemon} when it re-invokes the CLI). Without it a
 * `serve --mcp` invocation is a launcher that connects-or-spawns; with it, the
 * process IS the daemon and must never try to spawn another (infinite spawn).
 */
export const DAEMON_INTERNAL_ENV = 'SPANNERCG_DAEMON_INTERNAL';

/**
 * Spawn the shared daemon as a fully detached background process: its own
 * session/process group (so a SIGHUP/SIGINT to the launcher's terminal can't
 * reach it) with stdio decoupled from the launcher (logs to
 * `.spannercg/daemon.log`). Re-invokes the *same* CLI faithfully across dev and
 * bundled launches by reusing `process.argv[0]` (the right node), the current
 * `process.execArgv` plus the runtime flags (so the daemon never re-execs)
 * and `process.argv[1]` (this script). The spawned process self-arbitrates the
 * O_EXCL lock, so racing launchers may each spawn one — losers exit and every
 * launcher proxies through the single winner.
 */
export function spawnDetachedDaemon(root: string, callerEnv: NodeJS.ProcessEnv = process.env): void {
  const scriptPath = process.argv[1];
  if (!scriptPath) {
    // No resolvable CLI entry point to re-invoke — let the caller fall back to
    // direct mode rather than spawn something broken.
    throw new Error('cannot resolve CLI script path to spawn the daemon');
  }

  const args = ['serve', '--mcp', '--path', root];
  let logFd: number | null = null;
  let stdio: StdioOptions = 'ignore';
  try {
    const logPath = getDaemonLogPath(root);
    fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
    logFd = fs.openSync(logPath, 'a', 0o600);
    stdio = ['ignore', logFd, logFd];
  } catch {
    stdio = 'ignore'; // no log file — discard daemon output rather than fail
  }
  try {
    // The daemon has no host: scrub the threaded host pid so it can't leak
    // into the daemon's env (and from there into anything the daemon spawns),
    // where a long-dead session's host pid would trigger spurious shutdowns.
    const env: NodeJS.ProcessEnv = { ...callerEnv, [DAEMON_INTERNAL_ENV]: '1' };
    delete env[HOST_PPID_ENV];
    const child = spawn(
      process.execPath,
      process.env.SPANNERCG_NO_RELAUNCH ? [...process.execArgv, scriptPath, ...args] : buildRelaunchArgv(scriptPath, args),
      {
        detached: true,
        stdio,
        windowsHide: true,
        env,
      },
    );
    child.unref();
  } finally {
    // The child holds its own dup of the log fd now; the launcher doesn't need it.
    if (logFd !== null) {
      try { fs.closeSync(logFd); } catch { /* ignore */ }
    }
  }
}
