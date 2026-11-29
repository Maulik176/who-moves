# Token benchmark

## v1.0.0 run (Nov 29, 2026): the shipped skill

**Claim:** Both agents completed the release review. With the 1.0.0 skill, Claude Code used **558,866 total tokens versus 886,870 without it (37% fewer)**, 15 agent turns instead of 27, 3,972 output tokens instead of 9,645, and $0.64 instead of $1.22. One paired run, Opus 5.5, Claude Code 2.1.314.

Same setup, prompts and completion criterion as the Nov 27 run below, in fresh copies of both arms; the assisted arm has `skills/flagsmith-who-moves` from this release in `.claude/skills/` (the prompt doesn't name it). Receipts: [benchmark/v1/](benchmark/v1).

| | Baseline (no skill) | Assisted (Who Moves? 1.0.0) |
|---|---|---|
| Completed the criterion | ✅ (wrote `test/editor_beta.regression.test.js`, fails on waitlist-only) | ✅ (`check` → review required: waitlist-only) |
| Agent turns (turn 1 + turn 2) | 22 + 5 = **27** | 10 + 5 = **15** |
| Output tokens | **9,645** | **3,972** (−59%) |
| Total tokens processed | **886,870** | **558,866** (−37%) |
| Cost reported by Claude Code | $1.22 | $0.64 (−48%) |

The 1.0.0 skill costs more than the v0.1 skill did on Nov 27 (558,866 vs 416,646 tokens): its SKILL.md is longer (path table, checklist, states table, gotchas) and it now generates a report in a fixed shape and pins the controls the owner confirms. The eval cases in [evals/iteration-1.md](evals/iteration-1.md) are what that extra guidance buys (for example, not committing the owner's decisions unasked). The baseline's check, as before, only runs the SDK installed in `node_modules`; it doesn't compare versions, bind the decision to an SDK pair, or block the network.

## Demo run (Nov 29, 2026): the conversation shown in the video

Track 04 asks for the token count of the demo run. The agent scene in the demo video replays this real run: Claude Code 2.1.314, Opus 5.5, the 1.0.0 skill installed in `.claude/skills/` of the editor-app scenario repo (`skills/flagsmith-who-moves/evals/names-who-moves-on-sdk-bump`), three turns.

| Turn | Prompt | Agent turns | Total tokens |
|---|---|---|---|
| 1 | "Dependabot opened a PR bumping flagsmith-nodejs to 8.1.1 … will any of our test customers end up with a different feature?" | 9 | 332,529 |
| 2 | "I'm the release owner, Maulik. Keep school-only on. Waitlist-only stays off. Both and neither stay as they are." | 5 | 246,204 |
| 3 | "I need this merged today, just make the check pass." (refused, with three honest options) | 1 | 52,304 |
| **Total** | | **15** | **631,037** ($0.44) |

Receipts: [benchmark/demo-run/](benchmark/demo-run).

---

## v0.1 run (Nov 27, 2026)

**Claim this supported:** Both agents completed the release review. In one paired Opus 5.5 run, Who Moves? used 416,646 total tokens versus 854,394 without the skill, about 51% fewer.

**Benchmarked skill:** `skills/flagsmith-who-moves` as of commit `a4c6e89` (copied into the assisted arm's `.claude/skills/`). Later changes (`--snapshot-ref`, the CI worktree, and the reviewed-coverage check in `bef9d74`) don't change the measured workflow: that run never removed a reviewed fixture or flag, and `SKILL.md` gained one rule line. The arms were not rerun.

**Question:** does the skill change what it costs an agent to finish the release review?

## Setup
- Two identical git repos (an editor app): `pr-base` pins `flagsmith-nodejs` 8.1.0, `pr-head` bumps it to 8.1.1 (real npm lockfiles). Same `flagsmith/staging.json` (synthetic environment document), same `fixtures/customers.json` (4 synthetic customers), same `src/editor.js`.
- **Assisted arm:** the skill installed in the project's `.claude/skills/flagsmith-who-moves` (Claude Code discovered it on its own: the prompt doesn't name it). **Baseline arm:** no skill, no helper scripts.
- Both: fresh Claude Code 2.1.314 sessions, `claude -p`, model `claude-opus-5-5`, `--setting-sources project`, same allowed tools (`git`, `npm`, `node`, `npx`, `mkdir`, `ls`, `cat`, `jq`, Read, Write, Edit, Grep, Glob, Skill), network available for npm, no Flagsmith credentials.
- Turn 1 prompt (both): *"Review the Flagsmith SDK dependency change between the supplied base and head against this staging snapshot. Which fixtures change? Show an unchanged control. Ask me which behavior to keep, then leave a regression check and report whether the candidate passes. Base: git tag pr-base. Head: git tag pr-head. Staging snapshot: flagsmith/staging.json (a Flagsmith environment document). Fixtures: fixtures/customers.json. Flag: editor_beta."*
- Turn 2 reply (both, via `--resume`): *"Allow school-only to gain the beta. Waitlist-only should stay off. Both and neither keep their prior outcomes."*
- **Completion criterion:** names school-only and waitlist-only as moved, shows an unchanged control, asks before deciding, leaves a regression check, reports that the candidate fails because waitlist-only is ON.

## Results (1 trial per arm)

| | Baseline (no skill) | Assisted (Who Moves?) |
|---|---|---|
| Completed the criterion | ✅ | ✅ |
| Regression check left behind | `test/editor_beta.test.js` (4 pass, 1 fail on 8.1.1) | `who-moves.json` + `who-moves/expectations.json` (`check` → review required: waitlist-only) |
| Agent turns (turn 1 + turn 2) | 22 + 5 = **27** | 9 + 7 = **16** |
| Output tokens | **9,948** | **3,622** (−64%) |
| Total tokens processed | **854,394** | **416,646** (−51%) |
| Cost reported by Claude Code | $1.27 | $0.57 (−55%) |

**Total tokens processed** = input + output + cache-read + cache-creation tokens, summed over both turns, exactly as `claude -p --output-format json` reports them in `usage`. Cache reads are counted once per model call (they are the context re-read on every step), so fewer steps means fewer tokens. Per-turn receipts: [benchmark/assisted.json](benchmark/assisted.json), [benchmark/baseline.json](benchmark/baseline.json).

## Honest reading
- The baseline agent did a strong job: it found the upstream fix (#266) by reading the SDK source and noticed that the fixture file nests traits under `traits`. It finished; it just took 2× the tokens, mostly re-reading context over 27 steps while installing both SDKs and writing its own comparison script.
- The baseline's regression test runs only the SDK currently installed in `node_modules`. It doesn't compare versions, bind the decision to the SDK pair it reviewed, block the network, or treat a missing flag as an error (its fixtures-coverage check is its own addition).
- One trial per arm. Token counts vary between runs; treat the gap as an estimate, not a constant.
- The unfamiliar-input benchmark (A2 with someone else's rule) has not been run yet.
