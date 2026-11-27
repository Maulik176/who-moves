# Release decision: reproduced from a fresh clone

- **When:** 2026-11-27 21:48 IST
- **Clone:** `git clone` of this repository at `63d736217e95`, all tags and branches included
- **Command:** `./ci/release-evidence.sh` (base `example-base` = `3b6d7055d54a`, `flagsmith-nodejs` 8.1.0 → 8.1.1 for every case)
- **CLI exit:** `node skills/flagsmith-who-moves/scripts/who-moves.mjs check --config examples/editor-app/who-moves.json --base example-base --head <commit>`, run inside a worktree of that commit with `env -i PATH HOME` (no Flagsmith credentials).
- **CI exit (offline):** `WHO_MOVES_HEAD=<commit> ./ci/check.sh`: installs both SDKs, then runs `check --offline` in `docker run --network none --env-file /dev/null`.
- **This is local CI.** GitHub Actions has not run yet (the repository isn't public); `.github/workflows/who-moves.yml` calls the same `ci/check.sh`.
- Exit codes: `0` passed · `2` review required · `3` inconclusive.

| Case | Head commit | Expected | CLI exit | CI exit (offline) | Verdict |
|---|---|---|---|---|---|
| Raw upgrade, nobody reviewed it | `77abe840497b` (`example-head`) | 2 | 2 | 2 | review required: school-only/editor_beta moved OFF ("offline-value") -> ON ("segment_override") and nobody has reviewed it; waitlist-only/editor_beta moved OFF  |
| Reviewer accepts school-only, holds waitlist-only | `b0233c2ceb28` (`b0233c2`) | 2 | 2 | 2 | review required: waitlist-only/editor_beta is ON ("segment_override"), reviewer expects OFF (held) |
| Corrected targeting satisfies the decision | `63d736217e95` (`main`) | 0 | 0 | 0 | passed: all 4 fixture x flag checks match reviewed expectations (4 reviewed, 0 unchanged controls) on flagsmith-nodejs 8.1.1 |
| Reintroduced targeting regression | `84c5064b146b` (`demo/reintroduce`) | 2 | 2 | 2 | review required: waitlist-only/editor_beta is ON ("segment_override"), reviewer expects OFF (held) |
| Reviewed fixture removed (hold still recorded) | `c1b68be10455` (`demo/fixture-removed`) | 3 | 3 | 3 | inconclusive: 1 reviewed decision(s) were not checked: waitlist-only/editor_beta (held) fixture is no longer in the fixtures file. Restore the fixture or flag,  |

Verdict text is truncated to 160 characters. Step-by-step CI logs from the original review: [ci-1-unreviewed.log](ci-1-unreviewed.log), [ci-2-held.log](ci-2-held.log), [ci-3-corrected.log](ci-3-corrected.log), [ci-4-reintroduced.log](ci-4-reintroduced.log).
