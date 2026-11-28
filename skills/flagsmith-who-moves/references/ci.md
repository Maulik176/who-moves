# CI

Exit codes: `0` passed (or `no_sdk_change`) · `2` review required · `3` inconclusive. Both non-zero states fail the job.

## Option 1: the GitHub Action (recommended)
Runs on every PR. If the PR doesn't change the Flagsmith SDK it passes at once (`no_sdk_change`). If it does,
it replays the config's snapshot through both SDKs, writes a job summary and keeps **one** PR comment up to date
with who moves and which decisions fail.

```yaml
name: who-moves
on: [pull_request]
permissions:
  contents: read
  pull-requests: write   # only for the comment; without it the job summary still has the report
jobs:
  who-moves:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }          # the base commit's lockfile is read with git show
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - uses: Maulik176/who-moves@v1
        with:
          config: who-moves.json          # inputs: config, base, head, snapshot, comment, token
```
Outputs: `state`, `exit-code`, `markdown`, `junit` (paths, e.g. for a test-report action).

## Option 2: fully isolated (`ci/check.sh`)
Two steps, so the evaluation never has network access or credentials:
1. **prepare** (network): install the two pinned SDK versions into `.who-moves/sdk`.
2. **check** (no network): replay + enforce expectations in a container started with `--network none` and an
   empty environment, from a git worktree of the head commit.

```yaml
      - run: ./ci/check.sh path/to/who-moves.json
        env:
          WHO_MOVES_BASE: ${{ github.event.pull_request.base.sha }}
          WHO_MOVES_HEAD: ${{ github.event.pull_request.head.sha }}
```
In both, the evaluator blocks every socket, DNS and fetch call and fails as inconclusive if the SDK tries one,
and SDKs are installed with Flagsmith credentials stripped from the environment.

## Reports anywhere
`check --markdown FILE --junit FILE` writes the same result as Markdown (the PR comment) and JUnit XML (one test
case per fixture x flag; a failing status is a `<failure>`, an inconclusive run one `<error>`).
