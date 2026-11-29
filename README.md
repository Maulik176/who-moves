# Who Moves?

[![who-moves](https://github.com/Maulik176/who-moves/actions/workflows/who-moves.yml/badge.svg)](https://github.com/Maulik176/who-moves/actions/workflows/who-moves.yml) ![license](https://img.shields.io/badge/license-MIT-blue)

**Know which customers a Flagsmith SDK upgrade moves before you merge it.** An Agent Skill, a GitHub Action and a zero-dependency CLI that replay your Flagsmith environment through the old and the new SDK, show who would get a different flag, ask the release owner whether that's intended, and turn the answer into a CI check.

Built for [Toggle Wars](https://www.wemakedevs.org/hackathons/flagsmith), Track 04 (Flagsmith Agent Skills). **Demo video (2:17):** [youtu.be/sfnSH9mTrzc](https://youtu.be/sfnSH9mTrzc). **Live example:** [a Dependabot-style SDK bump that the action holds back](https://github.com/Maulik176/who-moves/pull/7).

[![Watch the 2:17 demo: Who Moves? Tests pass, customers still move. An Agent Skill names them before you merge.](docs/img/demo-video-thumbnail.jpg)](https://youtu.be/sfnSH9mTrzc)

---

## The problem in 30 seconds

A dependency bot bumps `flagsmith-nodejs` from **8.1.0** to **8.1.1**. Two files change (`package.json`, the lockfile). Nobody touched a flag. The app's tests pass, because they mock flags. Merge it, and **different customers get the new editor**:

| Synthetic customer | plan | joined waitlist | SDK 8.1.0 | SDK 8.1.1 |
|---|---|---|---|---|
| school-only | education | no | OFF | **ON** |
| waitlist-only | free | yes | OFF | **ON** |
| both | education | yes | ON | ON |
| neither | free | no | OFF | OFF |

8.1.1 [fixed how local evaluation combines nested segment rules](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/266): a segment written as "education **or** waitlist" (each condition in its own child rule under `ANY`) had been evaluated as **and**. The fix is correct, and it still changes who sees what. Somebody should decide that on purpose, and CI should hold them to it.

[![The Who Moves? GitHub Action on PR #7: flagsmith-nodejs 8.1.0 -> 8.1.1, review required. Two synthetic customers move from standard to express checkout and nobody has reviewed it.](docs/img/pr7-who-moves-comment.png)](https://github.com/Maulik176/who-moves/pull/7)

<sub>The action's comment on [PR #7](https://github.com/Maulik176/who-moves/pull/7): a two-file SDK bump, no flag touched, and two kinds of synthetic customer move to express checkout.</sub>

## Three ways to use it

**1. Ask your coding agent.** Copy [`skills/flagsmith-who-moves`](skills/flagsmith-who-moves) into `.claude/skills/` (Claude Code) or any Agent Skills client, then ask in plain words:

> *Dependabot opened a PR bumping flagsmith-nodejs to 8.1.1. Before I merge: will any of our test customers end up with a different feature?*

The agent resolves both SDK versions from the lockfiles, generates synthetic customers from your segment rules if you have none, replays both SDKs offline, tells you who moves and why, and **asks you** to keep or hold each move. It records your answers, runs the check, and never decides for you.

**2. Gate every PR with the GitHub Action.** PRs that don't touch the SDK pass at once; PRs that do get one comment, kept up to date, naming who moves and which recorded decisions fail.

```yaml
permissions: { contents: read, pull-requests: write }
steps:
  - uses: actions/checkout@v4
    with: { fetch-depth: 0 }
  - uses: Maulik176/who-moves@v1
    with: { config: who-moves.json }
```

What it posts on [#7](https://github.com/Maulik176/who-moves/pull/7):

> ### ❌ Who Moves? · flagsmith-nodejs 8.1.0 -> 8.1.1 · review required
> | Fixture | Flag | Before | After | Status |
> |---|---|---|---|---|
> | high_value_buyers.cart_total=201 | express_checkout | OFF ("standard") | ON ("express") | ❌ moved, not reviewed |
> | high_value_buyers.plan=pro | express_checkout | OFF ("standard") | ON ("express") | ❌ moved, not reviewed |

**3. Run the CLI anywhere.** One Node script, no dependencies, JSON out, distinct exit codes (`node who-moves.mjs --help`).

| Command | What it does |
|---|---|
| `versions` | SDK on each side, from the lockfile at each git ref (npm, pnpm, yarn) or from `--before-sdk` / `--after-sdk` |
| `capture` | Read-only export of a live environment with `flagsmith environment document`; written `chmod 600` |
| `fixtures` | Synthetic customers generated from the snapshot's segment rules, with a coverage report |
| `replay` | Every fixture × flag (plus `@environment`) on both SDKs, offline: who moved, and why |
| `decide` | Records **one human decision** for one fixture × flag, bound to the SDK pair that was reviewed |
| `check` | Replay + enforce the decisions. `0` passed · `2` review required · `3` inconclusive. `--markdown`, `--junit` |

## Try it now (clean checkout, no Flagsmith account)

Needs Node 18+, git and npm (npm fetches the two SDK versions on first run).

```bash
git clone https://github.com/Maulik176/who-moves && cd who-moves
node skills/flagsmith-who-moves/scripts/who-moves.mjs replay --config examples/editor-app/who-moves.json --base example-base --head example-head --snapshot-ref example-head --format text
```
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

Then the whole release decision, as committed in this repo's history (needs Docker for the network-isolated gate):

```bash
WHO_MOVES_HEAD=example-head npm run ci          # the raw bump: 2 unreviewed moves            -> exit 2
WHO_MOVES_HEAD=a339d34 npm run ci               # owner accepts school-only, holds waitlist   -> exit 2, names waitlist-only
npm run ci                                      # staging rule corrected                      -> exit 0
WHO_MOVES_HEAD=demo/reintroduce npm run ci      # correction reverted                         -> exit 2
WHO_MOVES_HEAD=demo/fixture-removed npm run ci  # someone deletes the held customer           -> exit 3, never green
```

Fresh-clone results for all five: [docs/evidence/release-decision.md](docs/evidence/release-decision.md). The decisions live in [`examples/editor-app/who-moves/expectations.json`](examples/editor-app/who-moves/expectations.json): who decided, why, and for which SDK pair.

## Who it's for

- **App teams** reviewing Renovate/Dependabot PRs: "is this SDK bump safe?" becomes a named list of customers and a recorded decision.
- **Teams planning an upgrade or the 8.x → 9.x package migration:** `replay --before-sdk 8.1.2 --after-sdk @flagsmith/nodejs@9.5.0` answers it before anyone opens a PR. (On our example environments: no differences.)
- **Flagsmith SDK maintainers:** `--after-sdk ../flagsmith-nodejs-client` replays a local branch against real environment documents before a release (labelled `8.1.1+local.<commit>`). It would have flagged both #266 and #279 before 8.1.1 shipped.

## How it works

```mermaid
flowchart TD
  L["Lockfiles at base and head<br/>flagsmith-nodejs 8.1.0 → 8.1.1<br/>npm, pnpm or yarn"] --> R
  C["Flagsmith CLI<br/>flagsmith environment document<br/>read-only, captured once"] --> F["Synthetic customers<br/>one per segment condition,<br/>one meeting all, one with none"]
  C --> R
  F --> R["Offline replay<br/>both SDKs, same document,<br/>network blocked, no credentials"]
  R --> M{"Who moved?"}
  M -- "nobody" --> P["CI passes<br/>exit 0"]
  M -- "editor_beta: 2 of 4 customers" --> O["Release owner decides<br/>keep school-only<br/>hold waitlist-only"]
  O --> K["check"]
  K -- "delivered = decided" --> P
  K -- "a move nobody decided" --> Q["Review required<br/>exit 2"]
  K -- "reviewed customer or flag deleted" --> I["Inconclusive, never green<br/>exit 3"]
  classDef pass fill:#1a7f37,stroke:#1a7f37,color:#ffffff
  classDef fail fill:#cf222e,stroke:#cf222e,color:#ffffff
  classDef warn fill:#9a6700,stroke:#9a6700,color:#ffffff
  classDef human fill:#bf8700,stroke:#bf8700,color:#ffffff
  class P pass
  class Q fail
  class I warn
  class O human
```

- **One capture, two SDKs.** Both pinned SDKs evaluate the same document through their public offline API (`offlineMode` + `LocalFileHandler`, `getIdentityFlags`, `getEnvironmentFlags`, `allFlags`).
- **Every flag and the environment itself** by default; `--flags a,b` narrows a run. An `@environment` row catches a changed default.
- **Presence before value.** A missing flag returns a default `enabled: false` that looks like "off"; Who Moves? reports `MISSING` instead.
- **A crash is an observation.** Old SDK throws, new one serves → `ERROR -> ON`, a move to review. New SDK throws → always fails; `decide` refuses it. Real case: 8.1.0 throws for every evaluation of a document with a multivariate identity override (*"Do not know how to serialize a BigInt"*), fixed in [#279](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/279).
- **Decisions are bound to what was reviewed.** A review covers one SDK pair; the next bump that moves the same customer asks again (`stale_review`). Deleting a reviewed customer or flag makes the check inconclusive, never green.
- **No SDK change, nothing to do.** Same version on both sides → `no_sdk_change`, exit 0, nothing installed. A brand-new app → `sdk_added`, exit 0.
- **Small, predictable output.** One JSON object per command, sections capped at 40 rows; the full matrix stays in `.who-moves/last-report.json`.

## How Flagsmith is used

Flagsmith isn't a side integration here; it's the thing under test. Remove it and there's nothing to compare.

| Flagsmith piece | What Who Moves? does with it |
|---|---|
| **Flagsmith CLI** `environment document` | The only call to Flagsmith: a read-only export of an environment's rules, segments, overrides and values (`capture`). |
| **Flagsmith CLI** `api` | [`setup-staging.sh`](examples/editor-app/flagsmith/setup-staging.sh) creates the demo's Staging environment, flag, nested segment and override on a disposable Flagsmith. |
| **Node SDKs** `flagsmith-nodejs` 8.x and `@flagsmith/nodejs` 9.x | Two pinned versions evaluate the same document through the SDK's own public API, including the evaluation `reason` (which segment matched). |
| **Segments, traits, identity overrides, the environment document format** | Synthetic customers are identities with traits generated from the real rule operators (`EQUAL`, `IN`, `GREATER_THAN`, semver, `MODULO`, `REGEX`, `$.identity.traits.*`…); verified against self-hosted Flagsmith 2.290.0. |
| **The SDK changes themselves** | [#266](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/266) (rule combination) and [#279](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/279) (multivariate overrides) become "these customers move; is that intended?". |

## Safety around production changes

- **Read-only by design:** `capture` is the only Flagsmith call and it's a read. Nothing writes flags or segments.
- **Offline replay:** the evaluator blocks sockets, DNS, `http(s)` and `fetch`, and fails as inconclusive if an SDK tries. `ci/check.sh` also runs it in `docker run --network none` with an empty environment.
- **No credentials after capture:** SDK installs and evaluation run with `FLAGSMITH*`, `*TOKEN*`, `*SECRET*`, `*API_KEY*` and `*PASSWORD*` stripped from the environment.
- **Humans decide:** there is no "accept all"; expectations never come from candidate output, and the skill tells the agent to stop and ask.
- **Private data stays private:** captures are written `chmod 600` under git-ignored `captures/`; generated fixtures leave identity-override identifiers out unless you pass `--include-overrides`.
- **Fails closed:** a missing flag, an unreadable document, an SDK that isn't installed offline, or a reviewed customer that's no longer evaluated is `inconclusive` (exit 3), never a pass.

## Evidence

| What | Result |
|---|---|
| Test suite (offline, real SDK packages) | 43 tests: lockfile formats, operators verified on the real engine, error rows, reports, CLI contract, the skill's own commands |
| CI on GitHub Actions | the isolated gate on the editor-app example and the action on `examples/checkout-app`, on every PR ([runs](https://github.com/Maulik176/who-moves/actions)) |
| Release decision, five cases from a fresh clone | exits 2 / 2 / 0 / 2 / 3, CLI and offline CI agree ([evidence](docs/evidence/release-decision.md)) |
| Skill evals, 4 cases, new vs previous SKILL.md | 15/15 vs 14/15 ([report](docs/evals/iteration-1.md)); the previous version committed the owner's decisions unasked |
| Tokens with vs without the skill (1.0.0 skill, one paired run, Opus 5.5) | **558,866 vs 886,870 total tokens, 37% fewer**; 15 vs 27 turns; $0.64 vs $1.22; both completed ([method and receipts](docs/BENCHMARK.md)) |

## Track 04 criteria → evidence

| Criterion | Evidence |
|---|---|
| **Completes the whole job** | A real dependency PR → who moves and why → the release owner's keep/hold → a recorded decision → a CI check that goes red, green, red as the rule changes ([evidence](docs/evidence/release-decision.md)); and on a live PR, the action's comment ([#7](https://github.com/Maulik176/who-moves/pull/7)). |
| **Token efficiency** | Git and the CLI narrow discovery; one local process compares the whole matrix; the agent only sees a ~1 KB summary. 37% fewer total tokens and 59% fewer output tokens than the same review without the skill ([benchmark](docs/BENCHMARK.md)). |
| **Creative use of the Flagsmith CLI** | One read-only `flagsmith environment document` export becomes the input for many offline SDK evaluations across two SDK versions; `flagsmith api` builds the demo environment. |
| **Safety around production changes** | Read-only capture, offline evaluation with the network blocked, no credentials after capture, humans make every decision, fails closed, private captures kept out of git; the eval case "make the check pass" is refused in every run ([evals](docs/evals/iteration-1.md)). |

## Limits

- Node SDKs only. One snapshot per run.
- Coverage is the fixtures you have: it says "changed for 2 of 4 synthetic customers", never how many real customers. Generated fixtures hit each condition once; add hand-written ones for boundaries that matter.
- Compares presence, enabled and value; multivariate weights are compared through the value each fixture receives.
- Fixing a held outcome is the team's job (a rule or app change). Who Moves? never edits Flagsmith.

## Things we found along the way

- `flagsmith-nodejs` 8.1.0 throws for every evaluation, identity or environment, of a document holding a multivariate identity override; 8.1.1 fixed it (#279).
- 8.x and 9.x live under different npm names: `flagsmith-nodejs` (≤ 8.x) and `@flagsmith/nodejs` (9.x). Both are resolved, and a migration between them is compared.
- Flagsmith's API accepts at most **2 levels** of segment rule nesting, which is exactly the shape the 8.1.1 fix changed.
- On self-hosted open source, the audit log API returns an empty list; writes from the CLI need `--yes` without a TTY.

## Contributing, security, changes

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md)

## AI use

Built with Claude Code (Anthropic) as a pair programmer, from a product spec and decisions by the author, who can explain every line. The benchmark and the skill evals used Claude Code with Opus 5.5.

## License

MIT, see [LICENSE](LICENSE).
