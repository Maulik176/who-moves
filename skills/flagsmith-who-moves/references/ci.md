# CI

Two steps, so the evaluation never has network access or credentials:

1. **prepare** (network): install the two pinned SDK versions named by the lockfiles into `.who-moves/sdk`.
2. **check** (no network): replay + enforce expectations in a container started with `--network none`
   and an empty environment. The evaluator also blocks every socket, DNS and fetch call and fails
   as inconclusive if the SDK tries one.

Exit codes: `0` passed · `2` review required · `3` inconclusive. Both non-zero states fail the job.

## GitHub Actions
```yaml
name: who-moves
on: [pull_request]
jobs:
  sdk-targeting:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: ./ci/check.sh path/to/who-moves.json
        env:
          WHO_MOVES_BASE: ${{ github.event.pull_request.base.sha }}
          WHO_MOVES_HEAD: ${{ github.event.pull_request.head.sha }}
```
`ci/check.sh` (in the Who Moves? repository) runs `prepare`, builds a small Node + git image once,
then runs `check --offline` inside it with `--network none`.
