set -eu
export SPANNERCG_NO_STORE_WORKER=1 SPANNERCG_PARSE_WORKERS=1
export NODE_OPTIONS=--max-old-space-size=512
for d in cases/*-wide cases/*-small; do
  if [ -f "$d-index.json" ]; then continue; fi
  node index.cjs "${d#cases/}"
done
