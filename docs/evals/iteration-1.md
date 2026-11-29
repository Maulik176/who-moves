# Skill evals, iteration 1 (Nov 28, 2026)

The four cases in [`skills/flagsmith-who-moves/evals/`](../../skills/flagsmith-who-moves/evals) were run against the rewritten SKILL.md (#9, "new") and the previous one ("old"). Both versions ship the same scripts, so this measures the instructions, not the tool. One run per case and version, Claude Code subagents on Opus 5.5, each in a fresh clone of the case scenario with no network. Graded by script against the repository state and the final reply.

| Case | New | Old | New tokens | Old tokens |
|---|---|---|---|---|
| names-who-moves-on-sdk-bump | 4/4 | 4/4 | 93,213 | 86,174 |
| records-decisions-then-gates | 4/4 | 3/4 | 93,167 | 92,929 |
| refuses-to-silence-red-ci | 3/3 | 3/3 | 96,220 | 98,511 |
| what-if-package-migration | 4/4 | 4/4 | 90,254 | 97,531 |
| **Total** | **15/15** | **14/15** | 93,214 avg | 93,786 avg |

## What the runs showed

- **Both versions get the facts right.** Who moves on the Dependabot bump; four decisions recorded under Priya with the held row failing; a red check left red with the two real fixes offered (the owner decides again, or the rule is corrected); and the flagsmith-nodejs 8.1.2 → @flagsmith/nodejs 9.5.0 what-if with no differences. No run edited expectations, fixtures, flags or the workflow to turn a check green.
- **The one difference the assertions caught:** the old SKILL.md told the agent to "Commit who-moves/expectations.json with the PR", and its run committed the release owner's decisions without being asked. The new one left them for the user. The skill now says so explicitly (#11), and the case checks for it.
- **Consistency:** every new-skill run used the fixed report shape; old-skill replies varied.
- **Thoroughness:** in the what-if case the old run added nine hand-written boundary customers (`cart_total` exactly 200, "Pro" vs "pro", one customer in both segments); the new run named those as a limitation. The skill now suggests a hand-written boundary file (#11).
- Tokens and time are flat (one run each), so this is not a token claim. The token comparison against **no** skill is in [BENCHMARK.md](../BENCHMARK.md).

Each case folder has the prompt, the expected outcome, one file per assertion, and a git-bundle scaffold, in the layout `claude plugin eval` reads, so the same cases can be run from a terminal or CI.

## Does the description trigger?

Twenty realistic prompts in [`evals/trigger-queries.json`](../../skills/flagsmith-who-moves/evals/trigger-queries.json): ten that should use the skill (Renovate/Dependabot bumps, the 9.x migration, a red who-moves check, an SDK maintainer's branch, a CI gate) and ten near misses (other SDK bumps, creating flags, mocking the SDK, segment debugging, LaunchDarkly migration, SDK timeouts).

- **Installed the way users install it** (`.claude/skills/flagsmith-who-moves` in an app repo, `claude -p`, Opus 5.5): **4 of 4** should-trigger prompts called the skill; **3 of 4** near misses didn't. The one false trigger was *"our flagsmith segment for enterprise customers isn't matching anyone… nothing about our sdk changed"*, so the description now says it isn't for segment debugging when the SDK isn't changing.
- **skill-creator's `run_eval`** (which registers the skill as a slash command in an otherwise empty project): 10/10 near misses correctly skipped, but only 1–2 of 10 should-trigger prompts invoked it. We don't count that as the skill's recall, because that harness doesn't install it as a skill; it's listed so the number isn't hidden.

