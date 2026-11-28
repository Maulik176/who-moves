#!/usr/bin/env bash
# Puts the scenario repository (a git bundle) in the current directory, on the branch under review.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
git clone -q --branch "$(cat "$here/files/branch")" "$here/files/app.bundle" "$tmp/repo"
cp -R "$tmp/repo/." .
rm -rf "$tmp"
