# Contributing

Thanks for looking. Who Moves? is small on purpose: one Node script, no runtime dependencies, and every claim backed by a test that runs offline against the real Flagsmith SDK packages.

## Set up
```bash
git clone https://github.com/Maulik176/who-moves && cd who-moves
npm run ci        # installs flagsmith-nodejs 8.1.0 and 8.1.1 once, builds the isolated CI image (Docker)
npm test          # 40+ offline tests, ~40 s
```
`npm test` needs the two SDKs from `npm run ci` (or `node skills/flagsmith-who-moves/scripts/who-moves.mjs prepare --config examples/editor-app/who-moves.json --base example-base --head example-head`). It tells you if they're missing.

## Where things live
| Path | What |
|---|---|
| `skills/flagsmith-who-moves/SKILL.md` | The Agent Skill: what the agent reads. Keep it under 500 lines; every `node W <command> --option` it shows is checked against `--help` by a test |
| `skills/flagsmith-who-moves/scripts/who-moves.mjs` | The CLI: commands, comparison, expectations |
| `scripts/evaluate.cjs` | Loads one pinned SDK, blocks the network, evaluates fixtures offline |
| `scripts/generate.mjs`, `lockfiles.mjs`, `report.mjs` | Fixture generation, lockfile readers, Markdown/JUnit |
| `skills/flagsmith-who-moves/evals/` | Agent eval cases (`claude plugin eval` layout) |
| `action.yml`, `ci/` | GitHub Action and the network-isolated CI gate |
| `examples/` | `editor-app` (npm, hand-written fixtures, the full release story) and `checkout-app` (pnpm, generated fixtures) |

## Rules for changes
- **Fail closed.** Anything that can't be checked is `inconclusive` (exit 3), never a pass. Add a test that proves it.
- **Never decide for the human.** No code path may write an expectation that didn't come from `decide` with a reason.
- **No network during evaluation, no credentials anywhere after capture.** The evaluator's network block has its own test.
- **Bounded output.** Agents read this output; keep JSON and text small and predictable, and put the full matrix in the evidence file.
- **Synthetic data only** in examples and tests. Never commit a live capture.
- One change per PR, with a test, and a line in `CHANGELOG.md`.

## Running the skill evals
From `skills/flagsmith-who-moves` with Claude Code: `claude plugin eval . --allow-tools Write,Edit,Bash --scaffold`. These are real model runs; results from our own runs are in `docs/evals/`.
