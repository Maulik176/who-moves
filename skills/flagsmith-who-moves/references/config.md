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
| `flags` | Optional. Flag names to compare; each must exist in the snapshot or the run is inconclusive. Leave it out to compare **every** flag in the snapshot; `--flags a,b` narrows one run. |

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

## Rows, errors and the environment row
- Every fixture is evaluated with `getIdentityFlags`; one extra row, `@environment`, is evaluated with `getEnvironmentFlags` (no identity). It can be decided like any fixture: `decide --fixture @environment ...`. Fixture ids can't start with `@`.
- An SDK that throws is recorded as `ERROR` with its message. `ERROR -> ON` (old SDK threw, new one serves) is a normal move to review. An error on the **new** SDK fails `check` (status `error`) and `decide` refuses it.
- If both refs pin the same SDK version, `replay` and `check` print `no_sdk_change` and exit `0`.

