# checkout-app (example)

A second, smaller example: a pnpm app on `flagsmith-nodejs` 8.1.0 whose fixtures are **generated** from its own segment rules, with no hand-written customers.

- `flagsmith/staging.json`: synthetic environment document. `high_value_buyers` turns `express_checkout` on for `cart_total > 200` **or** `plan IN pro,enterprise` (each condition in its own child rule under `ANY`, the shape flagsmith-nodejs 8.1.1 changed). `india_footer` turns `new_footer` on for `country = IN` (a flat rule, unaffected).
- `who-moves/fixtures.generated.json`: written by `who-moves.mjs fixtures --out who-moves/fixtures.generated.json`.
- `who-moves.json`: no `flags`, so every flag in the snapshot is compared.

The repository's workflow runs the [Who Moves? action](../../action.yml) on this app for every PR. A PR that bumps its SDK to 8.1.1 gets a comment naming `high_value_buyers.cart_total=201` and `high_value_buyers.plan=pro`: they move from the standard to the express checkout, and nobody has reviewed that yet.
