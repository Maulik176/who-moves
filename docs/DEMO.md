# Demo recording script (target 2:30, hard stop 3:00)

Opening line: **"Nobody edited this flag. Two customers just gained access."**

Setup before recording (off camera):
```bash
cd who-moves && npm run ci >/dev/null            # installs both SDKs once, builds the CI image
git switch main && clear
```
Terminal font large, one window. Optional second window: the Flagsmith dashboard on the Staging environment.

| Time | Show | Say (keep it to this) | Command |
|---|---|---|---|
| 0:00 | The dependency diff | "Nobody edited this flag. Two customers just gained access. This PR only bumps the Flagsmith Node SDK: two files, zero flag changes, and the app's tests pass." | `git diff example-base example-head --stat` then `git diff example-base example-head -- examples/editor-app/package.json` |
| 0:20 | The skill in Claude Code | "I ask the agent in plain words." Prompt: *"Review this PR's Flagsmith SDK upgrade against our staging rules. Which of our test customers would see a different feature?"* | in `examples/editor-app`: `claude` (skill in `.claude/skills/flagsmith-who-moves`) |
| 0:40 | The Flagsmith CLI capture | "It reads staging once, read-only, with the Flagsmith CLI. No credential is used after this." | `node skills/flagsmith-who-moves/scripts/who-moves.mjs capture --environment <Staging key> --out captures/staging.private.json --format text` (or say: "the saved synthetic snapshot is the same document") |
| 0:55 | The two SDK results | "Both SDK versions evaluate the same document, offline. School-only and waitlist-only move from off to on. Both and neither stay put." | `node skills/flagsmith-who-moves/scripts/who-moves.mjs replay --config examples/editor-app/who-moves.json --base example-base --head example-head --snapshot-ref example-head --format text` |
| 1:15 | The reviewer holds one back | "The release owner allows school-only and holds waitlist-only." Show the agent asking, then the answer. | in Claude: *"Allow school-only. Waitlist-only stays off. Both and neither keep their outcomes."* |
| 1:35 | Red CI | "CI is red, and it names the customer: waitlist-only is on, the reviewer expects off." | `WHO_MOVES_HEAD=$(git log --format=%h --grep '^Record release-owner' -1) npm run -s ci` |
| 1:55 | Where the decision persists | "The decision lives in the repo, with who decided, why, and for which SDK pair." | `cat examples/editor-app/who-moves/expectations.json \| head -20` |
| 2:05 | Correction → green | "We fix the staging rule, not the expectation. Same four customers: green." | `git show --stat $(git log --format=%h --grep "^Correct staging rule" -1)` then `npm run -s ci` |
| 2:20 | Safety + tokens | "Delete the held customer to sneak past CI? Inconclusive, not green. Replay runs with no network and no credentials. Both agents completed the review; with the skill it took about 51% fewer tokens: 416,646 versus 854,394." | `WHO_MOVES_HEAD=demo/fixture-removed npm run -s ci` |
| 2:40 | Close | "Who Moves? Know who moves before you merge." Show the README's replay command. | n/a |

## Token count of the demo run (Track 04 asks for it)
The run shown in the video needs its own count, separate from the benchmark:
- Recording in interactive Claude Code: when the run finishes, type `/cost` (or check the status line) and **show it on screen**, then write the numbers into `docs/BENCHMARK.md` under "Demo run".
- Or run the agent part headless and keep the receipt:
  `claude -p "<prompt>" --output-format json > docs/benchmark/demo-run.json`, then `--resume <session_id>` with the reviewer's answer into `demo-run-turn2.json`; sum `usage` as in BENCHMARK.md.
- Say the number out loud in the video, and say it's one run.

Rules for the recording:
- Never show `playground/.env`, `captures/*.private.json` contents, or a real API key on screen.
- Say "synthetic customers" at least once; never imply real customer counts.
- If live capture isn't available, say clearly that the replay uses the saved synthetic snapshot.
- Record a rough take first, before polishing.
