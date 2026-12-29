#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
export SPANNERCG_STABLE_IDS=1 SPANNERCG_POSITION_MAPS=1
node typescript-proof.cjs ../objlogs/{final,extended}.jsonl >../objlogs/typescript-proof.json 2>../objlogs/proof.log &
proof=$!
node audit.cjs >../objlogs/audit.json 2>../objlogs/audit.log
wait "$proof"
gzip -knf ../objlogs/audit.json
