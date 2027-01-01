/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import * as fs from 'fs';
import * as path from 'path';

/** The credentials file that google-auth-library would load, in its own order of
 * preference. Empty variables count as unset. The file can change under a running process. */
export function defaultCredentials(env: NodeJS.ProcessEnv = process.env): string | null {
  const { GOOGLE_APPLICATION_CREDENTIALS, google_application_credentials, CLOUDSDK_CONFIG, APPDATA, HOME } = env;
  const dir = CLOUDSDK_CONFIG || (process.platform === 'win32' ? APPDATA && path.join(APPDATA, 'gcloud') : HOME && path.join(HOME, '.config', 'gcloud'));
  const file = GOOGLE_APPLICATION_CREDENTIALS || google_application_credentials || (dir && path.join(dir, 'application_default_credentials.json'));
  if (!file) return null;
  try { return fs.readFileSync(file, 'utf8'); }
  catch { return null; }
}

/** Whether a credentials file alone settles the identity. Federated and
 * impersonated accounts take theirs from sources that can change separately. */
export function fixedIdentity(credentials: string): boolean {
  try { return ['authorized_user', 'service_account'].includes(JSON.parse(credentials).type); }
  catch { return false; }
}
