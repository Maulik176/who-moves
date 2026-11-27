# who-moves.json

Put it next to the app's `package.json`. Paths are relative to this file.

```json
{
  "lockfile": "package-lock.json",
  "snapshot": "flagsmith/staging.json",
  "fixtures": "who-moves/fixtures.json",
  "expectations": "who-moves/expectations.json",
  "flags": ["editor_beta"]
}
```

| Key | Meaning |
|---|---|
| `lockfile` | npm lockfile (v1, v2 or v3) that pins the Flagsmith Node SDK. Read at both git refs with `git show`. |
| `snapshot` | A Flagsmith environment document (`flagsmith environment document <env>`). Use a synthetic one for CI; pass a private live capture with `--snapshot`, or `--snapshot-ref <ref>` to use the file as committed at a git ref. |
| `fixtures` | Synthetic customers: `[{"id": "school-only", "traits": {"plan": "education"}}]`. No real customer data. Removing a fixture that has a reviewed decision makes `check` inconclusive (exit 3). |
| `expectations` | Written only by `decide` from a human's answer. Commit it; CI enforces it. |
| `flags` | Flag names to compare. Each must exist in the snapshot or the run is inconclusive. |

Supported SDK packages: `flagsmith-nodejs` (≤ 8.x) and `@flagsmith/nodejs` (9.x+), including npm aliases.
Comparison per fixture × flag: presence, enabled, and typed value. A flag missing from the SDK's
result is reported as `MISSING`, never as "off".

## Expectation entry (written by `decide`)
```json
{
  "fixture": "waitlist-only", "flag": "editor_beta",
  "expect": {"enabled": false},
  "decision": "held",
  "reason": "Waitlist alone must not grant the beta",
  "reviewer": "Maulik",
  "reviewed_change": {"package": "flagsmith-nodejs", "before": "8.1.0", "after": "8.1.1", "...": "..."}
}
```
`decision` is derived: `accepted` (keeps the new outcome), `held` (keeps the old one), `control`
(didn't move). A review only covers the SDK pair it saw: if a later PR moves the same fixture on a
different version pair, `check` asks for review again.
