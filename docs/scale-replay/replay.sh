#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${EMULATOR_DIR:?Set EMULATOR_DIR to the directory containing emulator_main}"
tmp=$(mktemp -d)
# Keep connection settings and local profiles out of this disposable run.
unset ${!SPANNERCG_@}
export XDG_CONFIG_HOME="$tmp/xdg" APPDATA="$tmp/xdg"
export SPANNER_EMULATOR_HOST=127.0.0.1:9010
export SPANNERCG_TELEMETRY=0
LD_LIBRARY_PATH="$EMULATOR_DIR" "$EMULATOR_DIR/emulator_main" --host_port="$SPANNER_EMULATOR_HOST" >"$tmp/emulator.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -rf "$tmp"' EXIT
sleep 1
kill -0 "$pid" || { cat "$tmp/emulator.log"; exit 1; }
case "$1" in
 reads|symbols)
    git -C "${HONO_REPO:?Set HONO_REPO to a Hono checkout}" archive e04b4f2fd72bf9f91b124ad6d422bc7eee39a074 src package.json | tar -x -C "$tmp"
    node read-seed.cjs
    node "$1.cjs" "$tmp" ;;
 status|pooled|manifest) node seed.cjs && node "$1.cjs" ;;
 consumers) node read-seed.cjs && node consumers.cjs ;;
 recovery) node recovery.cjs ;;
 pooled-recovery)
   sed -e "s/'graph-a'/'shared:pool-push'/g" -e "s/SpannerStore.create({...reg,database:/SpannerStore.create({...reg,repoId:repo,database:/" recovery.cjs | node ;;
 *) echo 'Use reads, symbols, status, pooled, consumers, manifest, recovery or pooled-recovery' >&2; exit 1 ;;
esac
