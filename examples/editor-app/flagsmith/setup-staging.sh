#!/usr/bin/env bash
# Create the demo's synthetic "Staging" environment in a DISPOSABLE Flagsmith project, using only the
# Flagsmith CLI. Needs an admin credential for that disposable instance (never production). Safe to re-run.
#
#   editor_beta: off by default; segment "editor_beta_audience" turns it on for
#   (plan = education) OR (joined_waitlist = yes), each condition in its own child rule under ANY.
#   (Flagsmith accepts at most 2 levels of rule nesting; this is exactly 2.)
#
# Usage: FLAGSMITH_ORGANISATION=<org id> ./setup-staging.sh [project-name]   (creates a new project)
#    or: WHO_MOVES_PROJECT_ID=<id> ./setup-staging.sh                       (adds a Staging env to an existing
#                                                                            disposable project; self-hosted free
#                                                                            plans allow 1 project per organisation)
set -euo pipefail
PROJECT="${1:-who-moves-demo}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
api() { flagsmith api "$@"; }

if [ -n "${WHO_MOVES_PROJECT_ID:-}" ]; then
  pid="$WHO_MOVES_PROJECT_ID"
  PROJECT="$(api "api/v1/projects/$pid/" | jq -r .name)"
else
  ORG="${FLAGSMITH_ORGANISATION:?set FLAGSMITH_ORGANISATION (new project) or WHO_MOVES_PROJECT_ID (existing project)}"
  pid=$(api api/v1/projects/ -F name="$PROJECT" -F organisation="$ORG" | jq -r .id)
fi

env_key=$(api "api/v1/environments/?project=$pid" | jq -r '[(.results // .)[] | select(.name=="Staging")][0].api_key // empty')
[ -n "$env_key" ] || env_key=$(api api/v1/environments/ -F name=Staging -F project="$pid" | jq -r .api_key)

fid=$(api "api/v1/projects/$pid/features/?search=editor_beta" | jq -r '[(.results // .)[] | select(.name=="editor_beta")][0].id // empty')
[ -n "$fid" ] || fid=$(api "api/v1/projects/$pid/features/" -F name=editor_beta -F default_enabled=false -f initial_value=offline-value | jq -r .id)

sid=$(api "api/v1/projects/$pid/segments/?q=editor_beta_audience" | jq -r '[(.results // .)[] | select(.name=="editor_beta_audience")][0].id // empty')
if [ -z "$sid" ]; then
  cat > "$tmp/segment.json" <<JSON
{"name": "editor_beta_audience", "project": $pid, "rules": [
  {"type": "ANY", "rules": [
    {"type": "ALL", "conditions": [{"operator": "EQUAL", "property": "plan", "value": "education"}]},
    {"type": "ALL", "conditions": [{"operator": "EQUAL", "property": "joined_waitlist", "value": "yes"}]}
  ]}
]}
JSON
  sid=$(api "api/v1/projects/$pid/segments/" -X POST --input "$tmp/segment.json" | jq -r .id)
fi

env_id=$(api "api/v1/environments/$env_key/" | jq -r .id)
has_override=$(api "api/v1/features/feature-segments/?environment=$env_id&feature=$fid" | jq -r --argjson s "$sid" '[(.results // .)[] | select(.segment==$s)] | length')
if [ "$has_override" = "0" ]; then
  cat > "$tmp/override.json" <<JSON
{"feature_segment": {"segment": $sid}, "enabled": true, "feature_state_value": {"type": "unicode", "string_value": "segment_override"}}
JSON
  api "api/v1/environments/$env_key/features/$fid/create-segment-override/" -X POST --input "$tmp/override.json" >/dev/null
fi

echo "project=$PROJECT ($pid) environment=Staging ($env_key) flag=editor_beta segment=editor_beta_audience ($sid)"
echo "export FLAGSMITH_PROJECT=$pid FLAGSMITH_ENVIRONMENT=$env_key"
