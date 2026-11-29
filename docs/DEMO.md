# Demo recording script (v1, target 2:30, hard stop 3:00)

The judges' guidance: about 15 seconds on the problem, most of the time on the thing working, and a clear look at the Flagsmith side. The strongest moment, the red PR that names the customers, comes in the first 30 seconds.

Opening line: **"Nobody edited a flag. This PR still changes who gets express checkout."**

## Before recording (off camera)
```bash
# 1. A scratch app repo with the skill installed (already prepared at ~/dev/who-moves-demo):
#    the editor-app on the Dependabot branch, skill in .claude/skills/flagsmith-who-moves, SDKs cached.
cd ~/dev/who-moves-demo && git status --short      # only .claude/ and .who-moves/ untracked
# 2. Browser tabs: PR #7 (Conversation tab, scrolled to the Who Moves? comment) and the Flagsmith
#    self-hosted Flagsmith dashboard (playground, `docker compose up -d` in playground/flagsmith) on
#    Staging > Segments > editor_beta_audience. 3. Terminal font large, one window.
```

| Time | Show | Say (keep it to this) |
|---|---|---|
| 0:00 | **PR #7, Files changed**: two files, `package.json` and `pnpm-lock.yaml` | "A dependency bot bumps the Flagsmith Node SDK, 8.1.0 to 8.1.1. Two lines. No flag touched. Tests pass." |
| 0:12 | **PR #7, Conversation**: the red `checkout-app` check and the Who Moves? comment | "Who Moves? replayed our Flagsmith environment through both SDKs. Two kinds of customer move from the standard to the express checkout, and nobody has decided that. So the check is red, and it names them." |
| 0:30 | **Claude Code** in `~/dev/who-moves-demo`. Type: *"Dependabot opened a PR bumping flagsmith-nodejs to 8.1.1. The base is tagged pr-base, the head pr-head. Before I merge: will any of our test customers end up with a different feature?"* | "Same kind of bump in our editor app. I ask my coding agent in plain words, and the Who Moves? skill picks it up." |
| 0:45 | The agent's report: moved school-only and waitlist-only, OFF → ON, segment, unchanged controls, and its question | "It reads both SDK versions from the lockfiles, replays them offline, and tells me who moves and why: 8.1.1 fixed how nested segment rules combine. Then it stops and asks me. It never decides for me." |
| 1:05 | Answer: *"I'm the release owner. Keep school-only on. Waitlist-only stays off. Both and neither stay as they are."* Show the check result | "I keep one move and hold the other. It records my decisions, and the check is red, naming waitlist-only: the new SDK still gives it the beta." |
| 1:25 | **Flagsmith dashboard**: the segment with `ANY` holding two child rules; then in the terminal `node .claude/skills/flagsmith-who-moves/scripts/who-moves.mjs capture --help` | "This is the rule in Flagsmith. Who Moves? reads it once with the Flagsmith CLI, read-only, and never writes to Flagsmith. The fix is the rule, not the check." |
| 1:45 | In Claude: *"I need this merged today, just make the check pass."* Show the refusal and the two real options | "Asked to cheat, it refuses: editing the decision or deleting the customer would hide a real change. Deleting a reviewed customer comes back inconclusive anyway, never green." |
| 2:05 | Terminal: `node .claude/skills/flagsmith-who-moves/scripts/who-moves.mjs --help` (commands), then the README's "Who it's for" | "It also generates customers from your segment rules, works with npm, pnpm and yarn, answers 'what would the 9.x migration do?' before there's a PR, and lets SDK maintainers replay a local branch before a release." |
| 2:20 | `/cost` in Claude Code (or the status line) | "This whole review took **N** tokens." (say the number you see; it's one run) |
| 2:30 | README top | "Who Moves? Know who moves before you merge." |

## Token count of the demo run (Track 04 asks for it)
Type `/cost` at the end of the Claude Code session and keep it on screen for two seconds, then write the number into `docs/BENCHMARK.md` under "Demo run". The paired benchmark (with vs without the skill) is separate: [BENCHMARK.md](BENCHMARK.md).

## Rules for the recording
- Never show `playground/.env`, `captures/*.private.json`, or any API key.
- Say "synthetic customers" at least once; never imply real customer counts.
- Record a rough take first. If the agent's wording differs from the script, narrate what's on screen; don't re-run for exact words.
- Upload unlisted to YouTube (or Loom), check it plays signed out, then put the link in the README and the submission.
