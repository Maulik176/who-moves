---
name: flagsmith-who-moves
description: Release review for Flagsmith SDK upgrades. Use when a pull request or branch changes the Flagsmith Node SDK version (flagsmith-nodejs or @flagsmith/nodejs) and someone asks whether customers will see different features, which users a dependency bump affects, or wants a regression check for flag targeting. Resolves both SDK versions from the git lockfiles, captures the staging environment once with the Flagsmith CLI (read-only), replays both pinned SDKs offline against the same document for synthetic customers, shows who moves, asks the release owner which outcomes to keep, records those decisions as a CI-enforced expectation file, and reports pass, review required or inconclusive.
license: MIT
compatibility: Node 18+, git, npm. The Flagsmith CLI v2+ is needed only for live capture. Replay and CI run offline without Flagsmith credentials.
metadata:
  author: Maulik Ranadive
  version: "1.0.0"
---

# Who Moves?

A dependency PR can change which customers get a feature without anyone editing a flag (e.g.
`flagsmith-nodejs` 8.1.0 → 8.1.1 changed how nested segment rules combine). This skill shows the
release owner exactly which synthetic customers move, takes their decision, and turns it into a check.

All work happens in `scripts/who-moves.mjs` (`W` below = this skill's `scripts/who-moves.mjs`). Run `node W <command> --help` for a command's options instead of reading the script.
Each command prints one small JSON object; act on its `state` and `summary`. Never paste the
snapshot or the evidence file into the conversation.

## Hard rules
1. **Never decide for the human.** Every `decide` call must reflect an explicit answer from the
   release owner for that fixture. Never copy observed outputs into expectations.
2. Capture is the only Flagsmith call and it is read-only. Never change flags.
3. Treat a capture as private: keep it out of commits, PRs and the chat (default path `captures/*.private.json` is git-ignored).
4. Exit `2` (review required) and `3` (inconclusive) both mean "not passing": report `summary`/`reason`, don't retry blindly.
5. Never edit or delete `who-moves/expectations.json`, fixtures or the `flags` list to make a check pass.

## Steps
1. **Find the config.** The app needs `who-moves.json` (lockfile, snapshot, fixtures, expectations, flags);
   see [references/config.md](references/config.md). If missing, create it. For fixtures, generate them:
   `node W fixtures --config <cfg> --out who-moves/fixtures.generated.json`, add that file to `fixtures`,
   and tell the human about any `coverage.gaps`. Never add `--include-overrides` unless the human asks.
2. **Versions.** `node W versions --config <cfg> --base <base ref> --head <head ref>`.
   For a GitHub PR: base = the PR's base branch commit, head = its head (`gh pr view N --json baseRefOid,headRefOid`).
   No PR yet ("what would upgrading to 9.5.0 do?"): skip the refs and pass `--before-sdk <current> --after-sdk <pkg@version>`
   to `replay`. A local SDK checkout works as a spec too (`--after-sdk ../flagsmith-nodejs-client`).
   If the SDK did not change, say so and stop: `replay`/`check` would only print `no_sdk_change` (exit 0).
3. **Snapshot.** If the human named a staging environment, capture it once (read-only):
   `node W capture --environment <name|client key> --out captures/staging.private.json`
   and pass `--snapshot captures/staging.private.json` to later commands. Otherwise use the config's snapshot.
4. **Replay.** `node W replay --config <cfg> --base <b> --head <h> [--snapshot <file>]`.
   Every flag in the snapshot is compared unless the config lists `flags` (or you pass `--flags a,b`).
   Report `summary`, the `changed` rows (before → after, with `why`), and one `unchanged_controls` row.
   `@environment` is the environment-level row (no identity). `ERROR -> ON` means the old SDK threw and the
   new one serves: a normal move to ask about. `errors_after` (the new SDK throws) can't be accepted: report it.
5. **Ask the release owner** for each changed fixture: keep the new outcome or hold the old one?
   Also confirm the controls keep their outcome. Wait for the answer.
6. **Record** each answer: `node W decide --config <cfg> --fixture <id> --flag <name> --expect on|off --reason "<their words>" --reviewer "<name>"`.
7. **Check.** `node W check --config <cfg> --base <b> --head <h> [--snapshot <file>]`.
   - `passed` → the candidate delivers every reviewed outcome.
   - `review_required` → name each failing fixture and why (e.g. "waitlist-only is ON, reviewer expects OFF (held)").
     A held outcome stays red until a reviewable correction (staging rule or app change) delivers it.
   - `inconclusive` → something could not run (missing flag, empty fixtures, unreadable snapshot,
     unresolved SDK version, network attempt), or a reviewed fixture/flag is no longer evaluated
     (`unevaluated_reviews`). Report `reason`/`summary`; a retired decision needs the reviewer's own commit.
8. **Report** in at most 6 lines: SDK versions, fixtures and flags tested, who moved, the decisions
   recorded, the check result, and the `replay` command. Commit `who-moves/expectations.json` with the PR
   so CI enforces it (example workflow: [references/ci.md](references/ci.md)).
