# Currency converter (TypeScript tool)

Converts amounts between currencies with the European Central Bank reference rates from the [Frankfurter API](https://frankfurter.dev). It shows how to:

- call a public API with `ctx.fetch`, restricted to one host by `network.allow`;
- request only `internet.read` (GET), with `risk: medium` to match the permission;
- use an optional configuration value (`default_base`);
- turn upstream responses into standard errors (`INVALID_INPUT` for an unknown currency, retryable `UPSTREAM_ERROR` for an outage);
- test without the network, using `createFakeFetch` from `@tapaworker/testing`.

| File | What |
|---|---|
| `tapaworker.resource.yaml` | Manifest: two actions, `internet.read`, `network.allow: [api.frankfurter.dev]` |
| `src/index.ts` | `Resource.create({ actions: { convert, list_currencies } })` with Zod schemas |
| `test/index.test.ts` | Vitest tests with a fake fetch; one opt-in live test |

## Run it

```bash
npm install
npx tapaworker validate
npx tapaworker test                 # standard report: manifest, actions, permissions, security, unit tests
npm test                            # unit tests only
TAPAWORKER_LIVE=1 npm test          # also call the real API
npx tapaworker dev                  # playground at http://localhost:4799
npx tapaworker package              # dist/currency-converter-1.0.0.tapaworker.tgz
```

Inside this repository the example resolves the SDK packages from the repository's `node_modules` (run `npm ci && npm run build` at the root first). To copy it out, replace the `extends` line in `tsconfig.json` with your own compiler options.

Try changing a URL in `src/index.ts` to another host: the tests fail with `PERMISSION_DENIED`, because `ctx.fetch` enforces the allowlist locally.
