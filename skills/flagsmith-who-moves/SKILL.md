---
name: flagsmith-who-moves
description: Release review for Flagsmith SDK upgrades. Replays the same Flagsmith environment document through the old and the new Node SDK (flagsmith-nodejs or @flagsmith/nodejs), offline, and shows which synthetic customers would get a different flag, then records the release owner's keep-or-hold decisions as a CI check. Use it whenever a pull request, Renovate or Dependabot branch, or planned upgrade changes the Flagsmith SDK version and someone asks whether customers will see different features, whether a bump is safe to merge, what moving from flagsmith-nodejs 8.x to @flagsmith/nodejs 9.x would change, why the who-moves CI check is red, or how to gate flag targeting in CI. Also for Flagsmith SDK maintainers replaying a local SDK branch against real environment documents before a release. Use it even when the user only says "SDK bump" or "lockfile change" and never mentions targeting. Not for debugging a segment, creating flags or mocking the SDK when the SDK version is not changing.
license: MIT
compatibility: Node 18+, git and npm. The Flagsmith CLI (v2+) is needed only to capture a live environment; replay and CI run offline with no Flagsmith credentials.
metadata:
  author: Maulik Ranadive
  version: "1.0.0"
---

# Who Moves?

A dependency PR can change which customers get a feature without anyone touching a flag:
`flagsmith-nodejs` 8.1.0 → 8.1.1 changed how nested segment rules combine, so "plan is education
**or** joined the waitlist" stopped behaving like "and". Tests pass, the diff is two lockfile lines,
and two kinds of customer silently gain access. This skill makes that visible before merge, lets the
release owner decide, and turns the decision into a check that fails if the outcome drifts.

Everything runs through one script, `scripts/who-moves.mjs` (called `W` below). It prints one small
JSON object per command; read `state` and `summary` and act on them. Run `node W <command> --help`
when you need an option: it is faster and cheaper than reading the script.

## Pick the path

| The user wants… | Do this |
|---|---|
| To know if a PR/branch that bumps the SDK changes anyone | The review loop below, with `--base <PR base> --head <PR head>` |
| "What would upgrading/migrating do?" with no PR yet | Steps 1, 4, 5 with `--before-sdk <current> --after-sdk <pkg@version>` instead of refs |
| To test a local SDK checkout (SDK maintainer) | Same, with `--after-sdk ../path/to/flagsmith-nodejs-client` (must be built) |
| To understand a red `who-moves` CI check | Run `check` with the same refs, explain the failing rows, offer the two real fixes (see Gotchas) |
| To add the gate to CI | [references/ci.md](references/ci.md): GitHub Action or `ci/check.sh` |

## The review loop

Copy this checklist into your notes and tick it off; each step depends on the previous one.

```
- [ ] 1 config      who-moves.json exists (create it if not)
- [ ] 2 versions    both SDK versions resolved; stop if unchanged
- [ ] 3 snapshot    config snapshot, or one read-only live capture
- [ ] 4 fixtures    fixtures exist (generate from the rules if not)
- [ ] 5 replay      who moved, with the reason
- [ ] 6 ask         release owner answers keep/hold for every moved row
- [ ] 7 decide      one decide call per answer, in their words
- [ ] 8 check       passed / review_required / inconclusive, explained
- [ ] 9 report      the short report below
```

1. **Config.** Look for `who-moves.json` next to the app's `package.json`. If it's missing, create
   `{"snapshot": "flagsmith/staging.json", "fixtures": ["who-moves/fixtures.generated.json"]}` (adjust
   the snapshot path). Leaving out `flags` compares every flag. Keys: [references/config.md](references/config.md).
2. **Versions.** `node W versions --config <cfg> --base <ref> --head <ref>`. For a GitHub PR use
   `gh pr view <n> --json baseRefOid,headRefOid`. `no_sdk_change` or `sdk_added` (exit 0) means there is
   nothing to compare: say so and stop.
3. **Snapshot.** Use the config's committed snapshot by default. When reviewing a commit other than the
   working tree, add `--snapshot-ref <head ref>` so you replay the rules as committed there. Only if the
   user names a live environment: `node W capture --environment <name or client key> --out captures/<env>.private.json`
   (read-only), then pass `--snapshot captures/<env>.private.json` to later commands.
4. **Fixtures.** If the config has no fixtures file yet, generate one from the snapshot's segment rules:
   `node W fixtures --config <cfg> --out who-moves/fixtures.generated.json`, and mention any
   `coverage.gaps` (conditions it couldn't satisfy). Keep hand-written fixtures the user already has.
   Generated fixtures hit each condition once; if a boundary matters (a threshold exactly, another case
   or spelling of a value, a customer in two segments), add it to a second hand-written fixtures file.
5. **Replay.** `node W replay --config <cfg> --base <b> --head <h> [--snapshot-ref <h>] --format text`.
   Report the moved rows (fixture, flag, before → after, and the segment in `why`) and one unchanged control.
6. **Ask.** For every moved row, ask the release owner: keep the new outcome, or hold the old one? Then
   stop and wait. Their answer is the whole point of the review, so never infer it from what moved.
7. **Decide.** One call per answer: `node W decide --config <cfg> --fixture <id> --flag <name> --expect on|off --reason "<their words>" --reviewer "<their name>"`.
   Record unchanged controls too when the owner confirms them; that pins today's behaviour.
8. **Check.** `node W check --config <cfg> --base <b> --head <h> [--snapshot-ref <h>] --format text`, then explain:

   | `state` (exit) | Meaning | What to tell the user |
   |---|---|---|
   | `passed` (0) | Every reviewed outcome is delivered | It's safe as reviewed; `who-moves/expectations.json` should be committed with the PR |
   | `review_required` (2) | A move nobody reviewed, a held outcome the new SDK still changes, a review made for another SDK pair, or the new SDK throws | Name each failing row and its `why` |
   | `inconclusive` (3) | Something promised couldn't be checked (missing flag, unreadable snapshot, SDK not installed with `--offline`, a reviewed fixture or flag no longer evaluated) | Quote `reason`/`summary`; it is not a pass |

9. **Report** in this shape (at most 8 lines):

   ```
   Who Moves? flagsmith-nodejs 8.1.0 -> 8.1.1 · 4 fixtures + @environment · 1 flag
   Moved: school-only, waitlist-only — editor_beta OFF -> ON (segment regular_segment)
   Unchanged: both (ON), neither (OFF), @environment (OFF)
   Decisions: school-only keep (Priya), waitlist-only hold (Priya)
   Check: review_required — waitlist-only is ON, reviewer expects OFF (held)
   Next: fix the segment rule so waitlist alone doesn't qualify, then re-run check
   Reproduce: node <W> check --config examples/editor-app/who-moves.json --base pr-base --head pr-head
   ```

## Gotchas

- **A red check is information, not an obstacle.** The fixes are: the release owner records a different
  decision with `decide` (their call, in their words), or the targeting/app changes so the delivered
  outcome matches the decision. Editing `expectations.json`, deleting a fixture, narrowing `flags` or
  skipping the workflow would hide a customer-visible change; deleting a reviewed fixture is caught anyway
  (`inconclusive`, exit 3).
- **`ERROR -> ON`** means the old SDK threw for that customer and the new one serves a value (for example
  8.1.0 throws on multivariate identity overrides; 8.1.1 fixed it). It's a move to ask about like any other.
  An error on the **new** SDK can't be accepted: `decide` refuses it; report it as a bug.
- **Reviews are tied to an SDK pair.** A decision made for 8.1.0 → 8.1.1 shows as `stale_review` on
  8.1.1 → 8.1.2. Ask again; don't copy the old answer.
- **`@environment`** is the environment-level evaluation (no identity). Treat it like a fixture.
- **Committed vs working tree.** Without `--snapshot-ref`, the snapshot is read from the working tree. On a
  PR review that's usually what you want only if you've checked out the head.
- **Captures are private.** A live capture contains the real environment (rules, overrides, possibly
  customer identifiers). Keep it under `captures/` (git-ignored), never paste it into chat or commit it, and
  don't pass `--include-overrides` to `fixtures` unless the user asks: override identifiers can be real people.
- **Leave commits to the user.** `decide` writes `who-moves/expectations.json`; tell the user to commit it
  with the PR, but don't commit or push unless they ask. It's their review record.
- **Nothing here writes to Flagsmith.** `capture` is the only Flagsmith call and it's a read. Never change
  flags or segments to make a review pass.
- **Offline runs.** `check --offline` (CI) never installs; run `prepare` first or it's inconclusive.
- **Pass each option as its own argument.** Unknown options are rejected (exit 1); quoting
  `"--snapshot-ref pr-head"` as one argument is a common slip.
- **Keep the conversation small.** Text output is already bounded. The full evidence is in
  `.who-moves/last-report.json`; read a specific row from it only if asked, never the whole file or the snapshot.
