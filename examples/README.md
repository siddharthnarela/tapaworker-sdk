# Examples

Complete resources that pass `tapaworker validate` and `tapaworker test`. Each one has its own README.

| Example | Language | Type | Shows |
|---|---|---|---|
| [`typescript-tool`](typescript-tool/) | TypeScript | tool | Currency conversion through `ctx.fetch` with a one-host `network.allow`, fake fetch in tests |
| [`python-tool`](python-tool/) | Python | tool | Web page title and summary through `ctx.fetch`, allowlist enforcement, live-test marker |
| [`api-integration`](api-integration/) | Python | integration | REST API with `api_key` auth, secrets, per-customer host, error mapping, mocked HTTP |
| [`workflow`](workflow/) | TypeScript | workflow | Chained steps, templates, `when`, `on_error`, calling another resource (mocked) |
| [`crm-followup`](crm-followup/) | TypeScript | tool | Platform capabilities: `ctx.crm` + `ctx.email` (`crm.read`, `email.send`), a dependency on `page-summary` through `ctx.resources.invoke`, safe mode, `createFakePlatform` and `tapaworker.mocks.json` |

The `workflow` example uses `when`, which runs locally but is refused by the registry in this release (no branches); `tapaworker publish` warns about it.

CI runs all of them (`npm run test:examples`): each example's own tests, `tapaworker validate`, `tapaworker test`, and the security checker.
