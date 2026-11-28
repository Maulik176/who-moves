#!/usr/bin/env bash
# Who Moves? CI gate. Same script locally and in GitHub Actions.
#   1. checkout: the HEAD ref into a temporary worktree, so config, snapshot and expectations are
#      exactly what that commit contains (not whatever is in your working tree)
#   2. prepare:  install the two pinned SDK versions named by the lockfiles (needs the npm registry)
#   3. check:    replay + enforce reviewed expectations inside a container with NO network and NO credentials
# Exit: 0 passed · 2 review required · 3 inconclusive (both non-zero states fail CI).
set -euo pipefail

CONFIG="${1:-examples/editor-app/who-moves.json}"
BASE="${WHO_MOVES_BASE:-example-base}"
HEAD="${WHO_MOVES_HEAD:-HEAD}"
NODE_IMAGE="${WHO_MOVES_NODE_IMAGE:-who-moves-ci:1}"
TOOL="skills/flagsmith-who-moves/scripts/who-moves.mjs"

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
BASE_SHA="$(git rev-parse --short=12 "$BASE^{commit}")"
HEAD_SHA="$(git rev-parse --short=12 "$HEAD^{commit}")"
echo "who-moves CI · config $CONFIG · base $BASE ($BASE_SHA) · head $HEAD ($HEAD_SHA)"

WT="$(mktemp -d "${TMPDIR:-/tmp}/who-moves-ci.XXXXXX")"
cleanup() { git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || rm -rf "$WT"; }
trap cleanup EXIT
git worktree add --quiet --detach "$WT" "$HEAD_SHA"
WORK="$(dirname "$CONFIG")/.who-moves"
# Reuse already-installed SDKs (they are keyed by package@version).
if [ -d "$ROOT/$WORK/sdk" ]; then mkdir -p "$WT/$WORK" && cp -R "$ROOT/$WORK/sdk" "$WT/$WORK/"; fi

cd "$WT"
node "$TOOL" prepare --config "$CONFIG" --base "$BASE_SHA" --head "$HEAD_SHA" --format text
# Keep the installed SDKs in the main checkout too: the next run and the offline test suite reuse them.
mkdir -p "$ROOT/$WORK" && cp -R "$WT/$WORK/sdk" "$ROOT/$WORK/"
docker image inspect "$NODE_IMAGE" >/dev/null 2>&1 || docker build -q -t "$NODE_IMAGE" "$ROOT/ci" >/dev/null

# Offline gate: no network namespace, no inherited environment, read-only source.
# The worktree's .git file points at the main repository, so mount that read-only too.
set +e
docker run --rm --network none --env-file /dev/null \
  -v "$ROOT/.git:$ROOT/.git:ro" -v "$WT:$WT:ro" -v "$WT/$WORK:$WT/$WORK" \
  -w "$WT" "$NODE_IMAGE" \
  node "$TOOL" check --config "$CONFIG" --base "$BASE_SHA" --head "$HEAD_SHA" --offline --format text
code=$?
set -e
mkdir -p "$ROOT/$WORK" && cp "$WT/$WORK/last-report.json" "$ROOT/$WORK/last-report.json" 2>/dev/null || true
case "$code" in
  0) echo "CI: PASSED" ;;
  2) echo "CI: FAILED (review required)" ;;
  3) echo "CI: FAILED (inconclusive)" ;;
  *) echo "CI: FAILED (exit $code)" ;;
esac
exit "$code"
