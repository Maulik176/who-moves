#!/usr/bin/env bash
# Reproduce the whole release decision from a clone and print a Markdown evidence table.
# For each case: the normal CLI (credential-free environment) and the offline CI gate
# (ci/check.sh: docker --network none, empty environment). Base is always example-base.
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel)"; cd "$ROOT"
TOOL="skills/flagsmith-who-moves/scripts/who-moves.mjs"
CONFIG="examples/editor-app/who-moves.json"
WORK="examples/editor-app/.who-moves"

ref() { git rev-parse --verify -q "$1^{commit}" >/dev/null && echo "$1" || echo "origin/$1"; }
HELD="$(git log --all --format=%h --grep '^Record release-owner decisions' -1)"
CASES=(
  "Raw upgrade, nobody reviewed it|example-head|2"
  "Reviewer accepts school-only, holds waitlist-only|$HELD|2"
  "Corrected targeting satisfies the decision|$(ref main)|0"
  "Reintroduced targeting regression|$(ref demo/reintroduce)|2"
  "Reviewed fixture removed (hold still recorded)|$(ref demo/fixture-removed)|3"
)

echo "| Case | Head commit | Expected | CLI exit | CI exit (offline) | Verdict |"
echo "|---|---|---|---|---|---|"
fail=0
for c in "${CASES[@]}"; do
  IFS='|' read -r name r want <<<"$c"
  sha="$(git rev-parse --short=12 "$r^{commit}")"
  wt="$(mktemp -d "${TMPDIR:-/tmp}/who-moves-ev.XXXXXX")"
  git worktree add --quiet --detach "$wt" "$sha"
  if [ -d "$ROOT/$WORK/sdk" ]; then mkdir -p "$wt/$WORK" && cp -R "$ROOT/$WORK/sdk" "$wt/$WORK/"; fi
  out="$(cd "$wt" && env -i PATH="$PATH" HOME="$HOME" node "$TOOL" check --config "$CONFIG" --base example-base --head "$sha")"; cli=$?
  WHO_MOVES_HEAD="$sha" "$ROOT/ci/check.sh" "$CONFIG" >/dev/null 2>&1; ci=$?
  git worktree remove --force "$wt" >/dev/null 2>&1
  verdict="$(printf '%s' "$out" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d);process.stdout.write((j.summary||((j.state||"")+": "+(j.reason||""))).replace(/\|/g,"/").slice(0,160))})')"
  ok=$([ "$cli" = "$want" ] && [ "$ci" = "$want" ] && echo "" || echo " ⚠️")
  [ -n "$ok" ] && fail=1
  echo "| $name | \`$sha\` (\`${r#origin/}\`) | $want | $cli | $ci | $verdict$ok |"
done
exit $fail
