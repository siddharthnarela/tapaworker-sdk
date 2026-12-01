# Testing

There are three layers of tests. `tapaworker test` runs all of them and writes one report.

| Layer | Who writes it | What it proves |
|---|---|---|
| Standard checks | The CLI | The manifest is valid, the code matches it, inputs and outputs are validated, permissions are enforced, the conformance fixtures pass, and the security checks pass |
| Action examples | You, in the manifest (`examples:`) | Example inputs validate. For actions with `side_effects: none`, the outputs match exactly. |
| Unit tests | You (`tests/`) | Your logic, error handling and upstream edge cases, against fakes |

## `tapaworker test`

```bash
tapaworker test                 # everything
tapaworker test --action convert
tapaworker test --offline       # skip dependency audits (reported as skipped, not passed)
tapaworker test --report out.json
```

The report follows `tapaworker.test-report/1` ([`spec/artifact.md`](../spec/artifact.md)). It has seven sections (Manifest Validation, Action Registration, Input Validation, Output Validation, Permission Validation, Security Checks, Execution Tests), a summary, and a result: `READY_FOR_REVIEW` or `NOT_READY`. The same report goes into your artifact as `test-results.json`, and the registry will require `READY_FOR_REVIEW`.

Python projects can produce the same report from pytest's side with `python -m tapaworker_testing report --run-tests --json report.json`.

## TypeScript unit tests

The CLI runs `tests/*.test.ts` with Node's built-in test runner (`node --test`), after bundling them with esbuild. Use `node:test` and `node:assert`, plus `@tapaworker/testing`:

| Helper | Use |
|---|---|
| `invoke(resource, action, input, opts)` | The full protocol response (`status`, `output`, `error`, `logs`, `usage`) |
| `invokeOk<T>(...)` | Returns the output; throws if the call failed |
| `invokeError(...)` | Returns the error body; throws if the call succeeded |
| `createFakeFetch()` | Canned HTTP: `.get(url, reply)`, `.post(...)`, `.on({method, url, reply, times})`. `.calls` records every request. URLs match exactly, by a `*` prefix, by RegExp, or by predicate. |
| `opts.config`, `opts.secrets`, `opts.permissions`, `opts.context` | Per-call configuration, secrets, granted permissions and context overrides |
| `opts.knowledge` | Documents (or a client) for `ctx.knowledge.search` |
| `opts.resources` | Mocks for other resources, keyed `"<resource-id>#<action>"`: `{ output }` or `{ error: { code, message } }` |
| `opts.manifest` | A project directory or a manifest object. Default: the project found from the working directory. |

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke } from "@tapaworker/testing";
import resource from "../src/index.js";

test("upstream 503 is a retryable UPSTREAM_ERROR", async () => {
  const fetch = createFakeFetch().get("https://api.example.com/*", { status: 503, body: "down" });
  const res = await invoke(resource, "lookup", { id: "42" }, { fetch, secrets: { api_key: "test-key" } });
  assert.equal(res.error?.code, "UPSTREAM_ERROR");
  assert.equal(res.error?.retryable, true);
});
```

`ctx.fetch` still enforces `network.allow` and permissions when a fake fetch is installed. A test that expects `PERMISSION_DENIED` for a forbidden host therefore proves what production will do.

## Python unit tests

The `tapaworker-testing` package registers a pytest plugin. Fixtures:

| Fixture | Use |
|---|---|
| `invoke(action, input, *, config=, secrets=, permissions=, context=)` | Returns an `InvokeResult`: `.assert_ok()` returns the output, `.assert_error(code)` returns the error, plus `.logs`, `.usage` and `.raw` |
| `fake_http` | Canned responses for `ctx.fetch`: `.get/.post/.put/.patch/.delete(url_or_regex, status=, json=, text=, headers=)`. Each route records `.calls`. Unmatched requests fail the test. |
| `tapaworker_config`, `tapaworker_secrets` | Defaults for every `invoke`. Override them in `conftest.py`. |
| `fake_knowledge`, `fake_resources` | Back `ctx.knowledge.search` and `ctx.resources.invoke` (`.register(id, action, output)`, `.fail(id, action, code)`) |
| `mock_context(action, ...)` | An `ActionContext` for unit-testing helper functions directly |
| `tapaworker_conformance` | `.assert_passes()` runs the generic conformance fixtures through the real runner |

```python
def test_rate_limit_is_retryable(invoke, fake_http):
    fake_http.get("https://api.example.com/items", status=429, headers={"retry-after": "30"})
    err = invoke("list_items", {}).assert_error("RATE_LIMITED")
    assert err["retryable"] is True


def test_secret_never_leaks(invoke, fake_http):
    fake_http.get("https://api.example.com/items", status=401, json={"error": "bad key"})
    result = invoke("list_items", {}, secrets={"api_key": "sk-test-123456"})
    assert "sk-test-123456" not in str(result.raw)
```

Real network calls are blocked in tests. Mark a test with `@pytest.mark.tapaworker_live` to let it reach `network.allow` hosts, and run it with `TAPAWORKER_LIVE=1 pytest -m tapaworker_live`.

## What to test

- The happy path, with outputs checked field by field.
- Every upstream failure you handle: 401, 404, 429, 5xx, malformed bodies.
- Input edge cases the schema cannot express.
- **Permissions**: an action called without its permission returns `PERMISSION_DENIED`.
- **Secrets**: a failing call does not echo the secret in errors, logs or output.
- **Configuration**: a missing required key returns `CONFIG_MISSING`.
- For workflows: each branch of `when`, and `on_error` behaviour with failing mocked resources.

## Conformance

`spec/conformance/` holds the fixtures every SDK must pass. `tapaworker test` runs the generic ones against your resource (malformed JSON, unknown actions, missing context, permission checks...). This repository's CI also runs the full suite against both SDKs with one harness (`npm run test:conformance`), so a TypeScript resource and a Python resource behave identically on the wire. The registry runs the same suite against your deployed function; `customRunnerTarget` in `@tapaworker/testing` lets you point it at any runner reached through an async function (see the package README).
