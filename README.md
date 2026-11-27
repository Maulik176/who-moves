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

- **Discovery via git:** versions come from both lockfiles (`git show <ref>:package-lock.json`), including npm aliases and lockfile v1–v3. Supports `flagsmith-nodejs` (≤ 8.x) and `@flagsmith/nodejs` (9.x+).
- **One capture, two SDKs:** the Flagsmith CLI exports the environment document once; both pinned SDKs evaluate those same bytes through their public offline API (`offlineMode` + `LocalFileHandler`).
- **Presence before value:** both SDKs return a default `enabled: false` for a flag that doesn't exist, which looks like a real "off". Who Moves? checks `allFlags()` first and reports `MISSING` as inconclusive, never as off.
- **Humans decide, CI enforces:** `decide` records one reviewer answer per fixture × flag in `who-moves/expectations.json`. There is no "accept all": expectations never come from candidate output. A review covers the SDK pair it saw, so a later bump that moves the same customer asks again.
- **Offline by construction:** the evaluator blocks sockets, DNS, `http(s)` and `fetch` and fails as inconclusive if the SDK tries; CI also runs it in `docker --network none` with an empty environment. No Flagsmith credential is ever needed after capture.
- **Small agent output:** every command returns one JSON object (~1 KB); the full matrix stays in `.who-moves/last-report.json`.

## Try it (clean checkout, no Flagsmith account needed)

Needs Node 18+, git, npm. Docker for the network-isolated CI gate.

```bash
git clone <this repo> who-moves && cd who-moves
node skills/flagsmith-who-moves/scripts/who-moves.mjs replay --config examples/editor-app/who-moves.json \
  --base example-base --head example-head --snapshot-ref example-head --format text
```
(`--snapshot-ref` replays the staging snapshot as committed at the upgrade PR, before the later correction.)
Expected: `editor_beta changed for 2 of 4 synthetic customers. school-only and waitlist-only went from OFF to ON.` with `both` and `neither` unchanged.

The CI gate checks out the head commit into a temporary worktree, installs both SDKs (network), then checks with `--network none`:
```bash
npm run ci                                            # main: PASSED (decisions recorded, staging rule corrected)
WHO_MOVES_HEAD=example-head npm run ci                # the raw upgrade PR, before any review: FAILED (2 unreviewed)
WHO_MOVES_HEAD=demo/reintroduce npm run ci            # the rejected behaviour reintroduced: FAILED, names waitlist-only
npm test                                              # 13 tests: generic rules, value-only change, A4 incomplete cases, A5 isolation
```

### The review, commit by commit (all in this repo's history)
| Commit | What happened | CI ([logs](docs/evidence)) |
|---|---|---|
| `example-base` | editor-app on `flagsmith-nodejs` 8.1.0 | — |
| `example-head` | bump to 8.1.1 (2 files, zero flag changes) | 🔴 2 customers moved, unreviewed |
| `Record release-owner decisions` | school-only accepted, waitlist-only held, both/neither kept | 🔴 waitlist-only is ON, reviewer expects OFF (held) |
| `Correct staging rule` | waitlist alone no longer grants the beta | 🟢 all 4 match |
| `demo/reintroduce` branch | correction reverted | 🔴 waitlist-only again |

### Live capture from a real Flagsmith (optional)
On a **disposable** Flagsmith (self-hosted or Cloud) with the CLI authenticated:
```bash
WHO_MOVES_PROJECT_ID=<id> examples/editor-app/flagsmith/setup-staging.sh   # creates Staging, editor_beta, the nested segment
node skills/flagsmith-who-moves/scripts/who-moves.mjs capture --environment <Staging client key> --out captures/staging.private.json
node skills/flagsmith-who-moves/scripts/who-moves.mjs replay --config examples/editor-app/who-moves.json --base example-base --head example-head --snapshot captures/staging.private.json --format text
```
Verified on self-hosted Flagsmith 2.290.0: the live export reproduces the same 4 rows. Captures are written `chmod 600` and git-ignored (`captures/`, `*.private.json`); replay runs with credentials stripped.

## Use it in your app

1. Copy `skills/flagsmith-who-moves` into your repo's `.claude/skills/` (Claude Code) or point any Agent Skills client at it.
2. Add `who-moves.json` next to `package.json` ([reference](skills/flagsmith-who-moves/references/config.md)), a synthetic `fixtures.json`, and a snapshot (synthetic for CI, or a private live capture).
3. Ask in plain words: *"Review this PR's Flagsmith SDK upgrade against our staging rules. Which test customers would see a different feature?"*
4. Commit `who-moves/expectations.json`; add the [CI step](skills/flagsmith-who-moves/references/ci.md).

## Measured: with vs without the skill

Fresh Claude Code sessions (Opus 5.5), same repo, same SDK bump, same snapshot and fixtures, same prompt and reviewer reply; the skill installed only in one arm. Both arms finished correctly. Details and receipts: [docs/BENCHMARK.md](docs/BENCHMARK.md).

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
| A4 Incomplete evidence | ✅ empty fixtures, unreadable document, missing flag, SDK not in lockfile, SDK not installed offline → exit 3 |
| A5 Isolation | ✅ `--network none` gate; evaluator blocks/reports network; private marker test |
| A6 Token evidence | ✅ one run per arm, both complete (above) |
| A7 Reuse and delivery | ⏳ skill discovered from a second app's `.claude/skills` in the benchmark; fresh-checkout run and video pending |

## Things we found along the way
- **8.x and 9.x live under different npm names:** `flagsmith-nodejs` (8.1.0, 8.1.1) and `@flagsmith/nodejs` (from 9.0.0). Who Moves? resolves both.
- Flagsmith's API accepts at most **2 levels** of segment rule nesting, which is exactly the shape the 8.1.1 fix changed.
- Self-hosted free plans allow **1 project per organisation**; the setup script can add a Staging environment to an existing disposable project.

## Limits
- Node SDKs and npm lockfiles only. One snapshot per run. Coverage is the fixtures you supply: it says "changed for 2 of 4 fixtures", never how many real customers.
- Compares flag presence, enabled and value; multivariate weights are compared through the value each fixture receives.
- Corrections are the reviewer's job (a staging rule or app change). Who Moves? never edits Flagsmith.

## AI use
Built with Claude Code (Anthropic) as a pair programmer, from a product spec and decisions by the author, who can explain every line. The benchmark used Claude Code with Opus 5.5.

## License
MIT, see [LICENSE](LICENSE).
