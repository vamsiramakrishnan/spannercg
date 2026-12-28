#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
[[ ${SPANNER_EMULATOR_HOST:-} =~ ^127\.0\.0\.1:9063$ ]] || { echo 'Local emulator required' >&2; exit 1; }
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
sha=e04b4f2fd72bf9f91b124ad6d422bc7eee39a074
# Keep an actual Git HEAD for the registry ancestry check, without checking out unrelated files.
mirror=$(cd "${HONO_REPO:-../hist-hono/mirror}" && pwd)
git clone -qn --no-local "$mirror" "$scratch/base"
git -C "$scratch/base" update-ref HEAD "$sha"
git -C "$scratch/base" checkout "$sha" -- src package.json
node hono-push.cjs "$scratch" "$sha" "${1:-120}"
