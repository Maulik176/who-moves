# Changelog

## 1.0.0 (2026-11-28)

First public release.

**Review**
- Replay one Flagsmith environment document through two pinned Node SDKs, offline, and show which synthetic customers get a different flag, with the segment that matched (#2).
- Every flag in the snapshot by default (`--flags` narrows), plus an `@environment` row (#2).
- SDK errors are observations: `ERROR -> ON` on the old SDK is a move to review; an error on the new SDK always fails and can't be accepted (#2).
- `decide` records one human decision per fixture × flag, bound to the SDK pair reviewed; `check` enforces them and is inconclusive if a reviewed customer or flag stops being evaluated.
- `no_sdk_change` and `sdk_added` exit 0 without installing anything (#2, #6).

**Inputs**
- `fixtures` generates synthetic customers from segment rules (one per condition, one meeting all, percentage-split samples, no-traits), with a coverage report; override identifiers only with `--include-overrides` (#3).
- SDK versions from npm (v1–v3, aliases, workspaces), pnpm (5.x–9.x, importers) and yarn (classic, berry) lockfiles, or `--before-sdk` / `--after-sdk` with an exact version, `pkg@version`, or a local SDK checkout (#4).
- `flagsmith-nodejs` 8.x and `@flagsmith/nodejs` 9.x, including a migration between them (#4).

**Output and CI**
- `--markdown` (PR comment) and `--junit` reports; a composite GitHub Action that keeps one PR comment current (#6, #8, #10).
- `--help` per command, `--version`, unknown options rejected (#5).
- Network-isolated gate `ci/check.sh` (Docker `--network none`, worktree of the head commit) (#1).

**Skill**
- SKILL.md rewritten to Agent Skills practice (path table, checklist, states table, report shape, gotchas) with four eval cases and a spec/drift test (#9, #11).
