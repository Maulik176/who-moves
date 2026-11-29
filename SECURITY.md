# Security

## What Who Moves? touches
- **Flagsmith:** only `flagsmith environment document` (read-only), and only when you run `capture`. It never writes flags, segments or overrides.
- **The network:** `prepare` (or a non-`--offline` run) installs the two pinned SDK versions from the npm registry with `--ignore-scripts`. Evaluation itself blocks sockets, DNS, `http(s)` and `fetch` and fails as inconclusive if an SDK tries to use them. `ci/check.sh` also runs evaluation in `docker run --network none` with an empty environment.
- **Credentials:** SDK installs and evaluation run with environment variables matching `FLAGSMITH*`, `*TOKEN*`, `*SECRET*`, `*API_KEY*` and `*PASSWORD*` removed. The Flagsmith CLI's own credentials are used only by `capture`.
- **Your data:** a live capture can contain real identifiers in identity overrides. `capture` writes it `chmod 600`; keep it under the git-ignored `captures/`. `fixtures` leaves override identifiers out unless you pass `--include-overrides`. Commit only synthetic snapshots.
- **The GitHub Action** needs `contents: read`, plus `pull-requests: write` only for its comment. On fork PRs with a read-only token it still reports in the job summary.

## Reporting a vulnerability
Please open a [private security advisory](https://github.com/Maulik176/who-moves/security/advisories/new) rather than a public issue. Include the command, the Node version and, if you can, a synthetic environment document that reproduces it. Expect a reply within a few days.
