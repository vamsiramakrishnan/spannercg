/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * What decides where a publication goes, and as whom.
 *
 * The background helper keeps the environment of whichever command started it.
 * A later `spannercg sync` may name another database, account or Git directory.
 * Both sides digest these inputs and the helper publishes only on a match. The
 * digest travels instead of the values, which can hold secrets.
 */

import { createHash } from 'crypto';
import { defaultCredentials, fixedIdentity } from '../db/default-credentials';

/** Families whose members select a backend, an account, a route or a Git repository. */
const SELECTS = /^(SPANNERCG_|CODEGRAPH_|SPANNER_|GOOGLE_|GCLOUD_|GCP_|GCE_|CLOUDSDK_|GRPC_|METADATA_SERVER_|SSL_|XDG_|GIT_)|_PROXY$|^(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_USE_ENV_PROXY)$/i;
/** Set by our own process plumbing, or by an editor for Git's prompts. */
const IGNORED = /^(SPANNERCG_(DAEMON_INTERNAL|HOST_PPID|WASM_RELAUNCHED|DAEMON_IDLE_TIMEOUT_MS|MCP_DEBUG)|GIT_(EDITOR|SEQUENCE_EDITOR|PAGER|ASKPASS|TERMINAL_PROMPT|AUTHOR_.*|COMMITTER_.*))$/;

export function writerIdentity(env: NodeJS.ProcessEnv = process.env): string {
  const inputs = Object.entries(env).filter(([name]) => SELECTS.test(name) && !IGNORED.test(name)).sort(([a], [b]) => a < b ? -1 : 1);
  return createHash('sha256').update(JSON.stringify([inputs, defaultCredentials(env)])).digest('hex');
}

/** Whether {@link writerIdentity} settles the account. Federated and impersonated
 * accounts also depend on tokens, commands or variables that it does not cover. */
export function keepsIdentity(env: NodeJS.ProcessEnv = process.env): boolean {
  const credentials = defaultCredentials(env);
  return credentials === null || fixedIdentity(credentials);
}
