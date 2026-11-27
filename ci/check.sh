#!/usr/bin/env bash
# Who Moves? CI gate. Same script locally and in GitHub Actions.
#   1. prepare: install the two pinned SDK versions named by the lockfiles (needs the npm registry)
#   2. check:   replay + enforce reviewed expectations inside a container with NO network and NO credentials
# Exit: 0 passed · 2 review required · 3 inconclusive (both non-zero states fail CI).
set -euo pipefail

CONFIG="${1:-examples/editor-app/who-moves.json}"
BASE="${WHO_MOVES_BASE:-example-base}"
HEAD="${WHO_MOVES_HEAD:-HEAD}"
NODE_IMAGE="${WHO_MOVES_NODE_IMAGE:-who-moves-ci:1}"
TOOL="skills/flagsmith-who-moves/scripts/who-moves.mjs"

cd "$(git rev-parse --show-toplevel)"
BASE_SHA="$(git rev-parse --short=12 "$BASE^{commit}")"
HEAD_SHA="$(git rev-parse --short=12 "$HEAD^{commit}")"
echo "who-moves CI · config $CONFIG · base $BASE ($BASE_SHA) · head $HEAD ($HEAD_SHA)"

node "$TOOL" prepare --config "$CONFIG" --base "$BASE_SHA" --head "$HEAD_SHA" --format text
docker image inspect "$NODE_IMAGE" >/dev/null 2>&1 || docker build -q -t "$NODE_IMAGE" ci >/dev/null

# Offline gate: no network namespace, no inherited environment, read-only source.
WORK="$(dirname "$CONFIG")/.who-moves"
set +e
docker run --rm --network none --env-file /dev/null \
  -v "$PWD:/repo:ro" -v "$PWD/$WORK:/repo/$WORK" \
  -w /repo "$NODE_IMAGE" \
  node "$TOOL" check --config "$CONFIG" --base "$BASE_SHA" --head "$HEAD_SHA" --offline --format text
code=$?
set -e
case "$code" in
  0) echo "CI: PASSED" ;;
  2) echo "CI: FAILED (review required)" ;;
  3) echo "CI: FAILED (inconclusive)" ;;
  *) echo "CI: FAILED (exit $code)" ;;
esac
exit "$code"
