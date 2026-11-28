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
| `lockfile` | Optional. Auto-detected at each ref: `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml` or `yarn.lock`, in the config's folder first, then each parent up to the repo root. Set it (relative to the config) to pin one. |
| `snapshot` | A Flagsmith environment document (`flagsmith environment document <env>`). Use a synthetic one for CI; pass a private live capture with `--snapshot`, or `--snapshot-ref <ref>` to use the file as committed at a git ref. |
| `fixtures` | One file or a list of files, merged (duplicate ids across files are inconclusive). Synthetic customers: `[{"id": "school-only", "traits": {"plan": "education"}}]`. No real customer data. Generate a starting set with `fixtures --out <file>`. Removing a fixture that has a reviewed decision makes `check` inconclusive (exit 3). |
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

## Generating fixtures
`node who-moves.mjs fixtures --config who-moves.json --out who-moves/fixtures.generated.json [--snapshot F | --snapshot-ref REF] [--include-overrides] [--dry-run]`
- Only segments that override at least one flag are used. Per segment: one identity per condition that satisfies only that condition (`<segment>.<trait>=<value>`), `<segment>.all` when it has more than one, and four samples for a percentage split. Plus `no-traits`.
- Supported: `EQUAL`, `NOT_EQUAL`, `CONTAINS`, `NOT_CONTAINS`, `GREATER_THAN(_INCLUSIVE)`, `LESS_THAN(_INCLUSIVE)` (numbers and `:semver`), `IN`, `IS_SET`, `IS_NOT_SET`, `MODULO`, simple `REGEX`, and `$.identity.traits.X` paths. Anything else is reported under `coverage.gaps`, never guessed.
- Identity-override identifiers are excluded unless `--include-overrides` (in a live capture they can be real customers).
- Ids that already exist in your own fixture files are not generated again. Read the file before committing it: values come from your segment rules.

## Choosing the two SDKs
- Default: the SDK pinned by the lockfile at `--base` and at `--head`.
- `--before-sdk SPEC` / `--after-sdk SPEC` replace one or both sides. `SPEC` is an exact version (`8.1.0`; the package follows the other side, or the major version), `pkg@version` (`@flagsmith/nodejs@9.5.0`), or a path to a local SDK checkout (it must be built; labelled `<version>+local.<commit>`). Ranges like `^8.1.0` are refused.
- With both specs, no git refs are needed: `replay --before-sdk 8.1.2 --after-sdk @flagsmith/nodejs@9.5.0` is a what-if for a planned upgrade or the 8.x → 9.x package migration.

