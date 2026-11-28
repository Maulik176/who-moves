# Who Moves?

**An Agent Skill that shows which customers a Flagsmith SDK upgrade moves, asks the release owner whether that's intended, and turns the answer into a CI check.**

Built for [Toggle Wars](https://www.wemakedevs.org/hackathons/flagsmith) · Track 04, Flagsmith Agent Skills.
Demo video: _link added at submission_

---

## The problem in 30 seconds

A dependency bot bumps `flagsmith-nodejs` from **8.1.0** to **8.1.1**. Two files change (`package.json`, `package-lock.json`). Nobody touched a flag. The app's tests pass. Merge it, and **different customers get the new editor**:

| Synthetic customer | plan | joined waitlist | SDK 8.1.0 | SDK 8.1.1 |
|---|---|---|---|---|
| school-only | education | no | OFF | **ON** |
| waitlist-only | free | yes | OFF | **ON** |
| both | education | yes | ON | ON |
| neither | free | no | OFF | OFF |

8.1.1 [fixed how local evaluation combines nested segment rules](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/266): a segment written as "education **or** waitlist" (each condition in its own child rule under `ANY`) was evaluated as **and** before. The fix is correct, and it still changes who sees what. Somebody should decide that on purpose.

**Who Moves?** puts that decision in front of the reviewer before merge, then makes CI hold them to it.

## How it works

```
git lockfiles ──► SDK versions        8.1.0 → 8.1.1   (git show base/head, exact versions)
flagsmith CLI ──► staging document    read-only `flagsmith environment document`, captured once
both SDKs     ──► offline replay      same bytes, same synthetic customers, network blocked
                  ──► who moved        "editor_beta changed for 2 of 4 synthetic customers"
release owner ──► decisions           accept school-only · hold waitlist-only · keep both/neither
CI (no network, no credentials) ──► passed | review required | inconclusive
```

- **Discovery via git:** versions come from the lockfile as committed at each ref (`git show <ref>:<lockfile>`): npm (v1–v3, aliases, workspaces), pnpm (5.x–9.x, monorepo importers) and yarn (classic and berry), found automatically from the app's folder up to the repo root. Supports `flagsmith-nodejs` (≤ 8.x) and `@flagsmith/nodejs` (9.x+), including a migration from one to the other.
- **Or say which SDKs:** `--before-sdk` / `--after-sdk` take an exact version (`8.1.0`), `pkg@version` (`@flagsmith/nodejs@9.5.0`) or a path to a local SDK checkout. That answers "what would upgrading do?" before anyone opens a PR, and lets SDK maintainers replay a branch (`--after-sdk ../flagsmith-nodejs-client`, labelled `8.1.1+local.<commit>`) against real environment documents before a release. A review recorded against a local build doesn't cover the published version.
- **One capture, two SDKs:** the Flagsmith CLI exports the environment document once; both pinned SDKs evaluate those same bytes through their public offline API (`offlineMode` + `LocalFileHandler`).
- **Presence before value:** both SDKs return a default `enabled: false` for a flag that doesn't exist, which looks like a real "off". Who Moves? checks `allFlags()` first and reports `MISSING` as inconclusive, never as off.
- **Fixtures from your rules:** `fixtures --out FILE` derives synthetic identities from each segment that overrides a flag (every supported operator, including semver, `IN`, `MODULO` and simple regexes), so the "only one condition is true" identities that expose rule-combination changes exist without anyone writing them. From the upgrade PR's snapshot it produces the same four shapes as the hand-written demo fixtures, and finds the same two moves.
- **Every flag, plus the environment itself:** with no `flags` in the config, every flag in the snapshot is compared (`--flags a,b` narrows a run). Each fixture is evaluated with `getIdentityFlags`, and one extra row, `@environment`, with `getEnvironmentFlags`, so a changed environment default shows up too.
- **A crash is an observation:** if the old SDK throws and the new one serves `ON`, that's a move (`ERROR -> ON`) the release owner can accept; the SDK's error and its cause are kept in the evidence. If the *new* SDK throws, `check` fails and `decide` refuses to accept it. Real case: `flagsmith-nodejs` 8.1.0 throws for every evaluation of a document with a multivariate identity override ("Do not know how to serialize a BigInt"); 8.1.1 fixed it ([#279](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/279)).
- **No SDK change, nothing to do:** if both refs pin the same SDK version, `replay` and `check` exit `0` with `no_sdk_change` without installing anything, so the gate can run on every PR.
- **Humans decide, CI enforces:** `decide` records one reviewer answer per fixture × flag in `who-moves/expectations.json`. There is no "accept all": expectations never come from candidate output. A review covers the SDK pair it saw, so a later bump that moves the same customer asks again. Deleting a reviewed fixture or deselecting a reviewed flag makes the check inconclusive, never green.
- **Offline by construction:** the evaluator blocks sockets, DNS, `http(s)` and `fetch` and fails as inconclusive if the SDK tries; CI also runs it in `docker --network none` with an empty environment. No Flagsmith credential is ever needed after capture.
- **Small agent output:** every command returns one JSON object (~1 KB); the full matrix stays in `.who-moves/last-report.json`.

## How Flagsmith is used

Flagsmith isn't a side integration here; it's the thing under test, end to end. Remove it and there's nothing to compare.

| Flagsmith piece | What Who Moves? does with it |
|---|---|
| **Flagsmith CLI** (`flagsmith environment document`) | The only call to Flagsmith: a read-only export of the staging environment's rules, segments, overrides and values, captured once ([`capture`](skills/flagsmith-who-moves/scripts/who-moves.mjs)). |
| **Flagsmith CLI** (`flagsmith api`) | [`setup-staging.sh`](examples/editor-app/flagsmith/setup-staging.sh) creates the demo's Staging environment, flag, nested segment and override on a disposable Flagsmith. |
| **Flagsmith Node SDK, two versions** (`flagsmith-nodejs` 8.1.0 and 8.1.1) | Both evaluate the same environment document through the SDK's own public API: `offlineMode`, `LocalFileHandler`, `getIdentityFlags`, `allFlags` and the evaluation `reason`. |
| **Segments, identity traits and the environment document format** | Synthetic customers are identities with traits; the segment rule is a real Flagsmith rule (2 levels: `ANY` holding two child rules), verified on self-hosted Flagsmith 2.290.0. |
| **The SDK change itself** | [flagsmith-nodejs-client#266](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/266): 8.1.1 combines child rules by their parent's type. Who Moves? turns that release note into "these two customers move; is that intended?". |

## Try it: replay from the saved synthetic snapshot (clean checkout, no Flagsmith account)

Needs Node 18+, git and npm (npm downloads the two SDK versions on first run). Docker only for the network-isolated CI gate.
**The installable skill is [`skills/flagsmith-who-moves/SKILL.md`](skills/flagsmith-who-moves/SKILL.md)** (with its `scripts/` and `references/`).

```bash
git clone <this repo> who-moves && cd who-moves
node skills/flagsmith-who-moves/scripts/who-moves.mjs replay --config examples/editor-app/who-moves.json --base example-base --head example-head --snapshot-ref example-head --format text
```
`--snapshot-ref example-head` replays the synthetic staging snapshot **as committed in the upgrade PR** (`examples/editor-app/flagsmith/staging.json`), before the later correction. Expected output (verified from a fresh clone with an empty environment, exit 0):
```
Who Moves? flagsmith-nodejs 8.1.0 -> 8.1.1 · example-base(3c593533af1a) -> example-head(0d6abaa850f1)
snapshot .who-moves/snapshot-at-ref.json sha256:d233a53e7451 · 4 fixtures + @environment · flags: editor_beta
  MOVED     school-only      editor_beta    OFF ("offline-value") -> ON ("segment_override")
  MOVED     waitlist-only    editor_beta    OFF ("offline-value") -> ON ("segment_override")
  unchanged both             editor_beta    ON ("segment_override")
  unchanged neither          editor_beta    OFF ("offline-value")
  unchanged @environment     editor_beta    OFF ("offline-value")
`editor_beta` changed for 2 of 4 synthetic customers. school-only and waitlist-only went from OFF ("offline-value") to ON ("segment_override"). Awaiting release-owner decision.
```

### The release decision, enforced by CI (local CI)
`ci/check.sh` checks out the head commit into a temporary worktree, installs both SDKs (network), then runs `check --offline` in `docker run --network none --env-file /dev/null`. Exit `0` passed · `2` review required · `3` inconclusive.
```bash
npm run ci                                            # main: PASSED, decisions recorded and staging rule corrected (exit 0)
WHO_MOVES_HEAD=example-head npm run ci                # raw upgrade PR: 2 unreviewed changes (exit 2)
WHO_MOVES_HEAD=demo/reintroduce npm run ci            # correction reverted: names waitlist-only (exit 2)
WHO_MOVES_HEAD=demo/fixture-removed npm run ci        # reviewed fixture deleted, its hold still recorded (exit 3)
./ci/release-evidence.sh                              # all five cases, CLI + offline CI, as a table
npm test                                              # 18 offline tests
```
Results from a fresh clone: [docs/evidence/release-decision.md](docs/evidence/release-decision.md). This is **local CI**: the GitHub Actions workflow ([.github/workflows/who-moves.yml](.github/workflows/who-moves.yml)) runs the same `ci/check.sh` but has not run on GitHub yet.

| Commit | What happened | CI ([logs](docs/evidence)) |
|---|---|---|
| `example-base` | editor-app on `flagsmith-nodejs` 8.1.0 | n/a |
| `example-head` | bump to 8.1.1 (2 files, zero flag changes) | 🔴 2 customers moved, unreviewed |
| `Record release-owner decisions` | school-only accepted, waitlist-only held, both/neither kept | 🔴 waitlist-only is ON, reviewer expects OFF (held) |
| `Correct staging rule` | waitlist alone no longer grants the beta | 🟢 all 4 match |
| `demo/reintroduce` branch | correction reverted | 🔴 waitlist-only again |
| `demo/fixture-removed` branch | waitlist-only fixture deleted, hold still in `expectations.json` | ⚪ inconclusive: the held decision is no longer checked |

**Where the decision persists:** [`examples/editor-app/who-moves/expectations.json`](examples/editor-app/who-moves/expectations.json), with the reviewer, reason, decision (accepted / held / control) and the SDK pair it was made for. `check` fails if any reviewed customer isn't evaluated any more.

### As a GitHub Action
Drop it into any app repo; every PR that changes the Flagsmith SDK gets one comment, kept up to date, naming who moves and which recorded decisions fail. PRs that don't touch the SDK pass at once.
```yaml
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: Maulik176/who-moves@v1
        with:
          config: who-moves.json
```
Full workflow, permissions and outputs: [references/ci.md](skills/flagsmith-who-moves/references/ci.md). This repository runs the action on [`examples/checkout-app`](examples/checkout-app) (pnpm, generated fixtures) for every PR. `check --markdown FILE --junit FILE` writes the same report for any other CI.

### Live staging capture (optional, needs a disposable Flagsmith and an admin credential)
This path talks to a real Flagsmith. Everything above uses only the saved synthetic snapshot. On a **disposable** Flagsmith (self-hosted or Cloud) with the CLI authenticated:
```bash
WHO_MOVES_PROJECT_ID=<id> examples/editor-app/flagsmith/setup-staging.sh   # creates Staging, editor_beta, the nested segment
node skills/flagsmith-who-moves/scripts/who-moves.mjs capture --environment <Staging client key> --out captures/staging.private.json
node skills/flagsmith-who-moves/scripts/who-moves.mjs replay --config examples/editor-app/who-moves.json --base example-base --head example-head --snapshot captures/staging.private.json --format text
```
Verified on self-hosted Flagsmith 2.290.0: the live export reproduces the same 4 rows. Captures are written `chmod 600` and git-ignored (`captures/`, `*.private.json`); replay runs with credentials stripped.

## Use it in your app

1. Copy `skills/flagsmith-who-moves` into your repo's `.claude/skills/` (Claude Code) or point any Agent Skills client at it.
2. Add `who-moves.json` next to `package.json` ([reference](skills/flagsmith-who-moves/references/config.md)) and a snapshot (synthetic for CI, or a private live capture). For fixtures, generate them from your segment rules and add any customers you care about by hand:
   ```bash
   node .claude/skills/flagsmith-who-moves/scripts/who-moves.mjs fixtures --config who-moves.json --out who-moves/fixtures.generated.json --format text
   ```
   For every segment that overrides a flag it writes one identity per condition ("only this condition"), one that meets all of them, and one with no traits, and reports which conditions it couldn't satisfy (an unusual regex, a non-trait property) instead of guessing. Identity-override identifiers are left out unless you pass `--include-overrides`, since in a live capture they can be real customers. `"fixtures"` in the config can list several files.
3. Ask in plain words: *"Review this PR's Flagsmith SDK upgrade against our staging rules. Which test customers would see a different feature?"*
4. Commit `who-moves/expectations.json`; add the [CI step](skills/flagsmith-who-moves/references/ci.md).

## Measured: with vs without the skill

**Both agents completed the release review. In one paired Opus 5.5 run, Who Moves? used 416,646 total tokens versus 854,394 without the skill, about 51% fewer.**

Fresh Claude Code sessions, same repo, same SDK bump, same snapshot and fixtures, same prompt and reviewer reply; the skill installed only in one arm (skill as of commit `a4c6e89`). Details, method and receipts: [docs/BENCHMARK.md](docs/BENCHMARK.md).

| | Without the skill | With Who Moves? |
|---|---|---|
| Finished (moved customers named, asked, left a check, reported fail) | ✅ | ✅ |
| Agent turns | 27 | **16** |
| Output tokens | 9,948 | **3,622** |
| Total tokens processed | 854,394 | **416,646 (−51%)** |
| Cost | $1.27 | **$0.57** |

One trial per arm; numbers will move between runs.

## Track 04 criteria → evidence

| Criterion | Evidence |
|---|---|
| Completes the whole job | A real dependency PR → who moved → the release owner's decisions → a persistent CI assertion that goes red/green/red ([logs](docs/evidence)). |
| Token efficiency | Git and the CLI narrow discovery; a local process compares the full matrix; only changed examples reach the model. −51% tokens vs no skill. |
| Creative use of the CLI | A git-selected SDK pair + one `flagsmith environment document` export + many offline SDK evaluations; swap the staging rule and rerun. |
| Safety around production changes | Capture is read-only; replay and CI are offline with no credentials; CI refuses unreviewed or stale outcomes; nothing is written to Flagsmith. |

## Acceptance status
| | Status |
|---|---|
| A1 Released upgrade | ✅ real lockfile diff → 8.1.0/8.1.1 → exactly the 4 rows (synthetic snapshot **and** live self-hosted capture) |
| A2 Unfamiliar input from a second person | ⏳ generic path tested (different flag, rule, traits, value-only change, no-change control); a second person's rule not yet run |
| A3 Whole review | ✅ red → decisions → red (held) → correction → green → reintroduced → red |
| A4 Incomplete evidence | ✅ empty fixtures, unreadable document, missing flag, SDK not in lockfile, SDK not installed offline, a reviewed fixture removed or flag deselected → exit 3 |
| A5 Isolation | ✅ `--network none` gate with an empty environment; evaluator blocks/reports network; private marker test; git history scanned for keys and captures (none) |
| A6 Token evidence | ✅ one paired run, both arms complete (above) |
| A7 Reuse and delivery | 🟡 fresh-clone replay + all five CI cases verified; skill discovered from a second app's `.claude/skills` in the benchmark. Demo video, public repo and a GitHub Actions run pending |

## Things we found along the way
- **8.x and 9.x live under different npm names:** `flagsmith-nodejs` (8.1.0, 8.1.1) and `@flagsmith/nodejs` (from 9.0.0). Who Moves? resolves both.
- Flagsmith's API accepts at most **2 levels** of segment rule nesting, which is exactly the shape the 8.1.1 fix changed.
- Self-hosted free plans allow **1 project per organisation**; the setup script can add a Staging environment to an existing disposable project.

## Limits
- Node SDKs only. One snapshot per run. Text output lists at most 40 rows per section (and unchanged rows only for runs of up to 12 checks); `.who-moves/last-report.json` always has every row. Coverage is the fixtures you supply: it says "changed for 2 of 4 fixtures", never how many real customers.
- Compares flag presence, enabled and value; multivariate weights are compared through the value each fixture receives.
- Corrections are the reviewer's job (a staging rule or app change). Who Moves? never edits Flagsmith.

## AI use
Built with Claude Code (Anthropic) as a pair programmer, from a product spec and decisions by the author, who can explain every line. The benchmark used Claude Code with Opus 5.5.

## License
MIT, see [LICENSE](LICENSE).
