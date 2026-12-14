# Testing

There are three layers of tests. `tapaworker test` runs all of them and writes one report.

| Layer | Who writes it | What it proves |
|---|---|---|
| Standard checks | The CLI | The manifest is valid, the code matches it, inputs and outputs are validated, permissions are enforced, the conformance fixtures pass, and the security checks pass |
| Action examples | You, in the manifest (`examples:`) | Example inputs validate. For actions with `side_effects: none`, the outputs match exactly. |
| Unit tests | You (`tests/`) | Your logic, error handling and upstream edge cases, against fakes |

Skills, policies, roles and Workers without code are tested differently: the platform runs their [quality tests](content.md#quality-tests-evals) with a real Worker before review.

## `tapaworker test`

```bash
tapaworker test                 # everything
tapaworker test --action convert
tapaworker test --offline       # skip dependency audits (reported as skipped, not passed)
tapaworker test --report out.json
```

The report follows `tapaworker.test-report/1` ([`spec/artifact.md`](../spec/artifact.md)). It has seven sections (Manifest Validation, Action Registration, Input Validation, Output Validation, Permission Validation, Security Checks, Execution Tests), a summary, and a result: `READY_FOR_REVIEW` or `NOT_READY`. The same report goes into your artifact as `test-results.json`, and the registry requires `READY_FOR_REVIEW`.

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
| `opts.platform` | A fake platform from `createFakePlatform({ contacts, slots, knowledge, resources, safeMode, approved, limits, connected })` behind `ctx.crm`, `ctx.email`, `ctx.calendar`, `ctx.knowledge` and `ctx.resources`. Inspect `platform.crm.contacts / notes / calls`, `platform.email.sent / captured / outbox`, `platform.calendar.bookings`, `platform.knowledge.added`, `platform.resources.calls`; seed with `platform.crm.addContact`, `platform.calendar.addSlots`, `platform.resources.register(id, action, output)` |
| `startFakeGateway({ platform })` | The same fakes behind a real socket that plays the egress proxy (absolute-form requests, `Proxy-Authorization`), for testing code that builds its own gateway services: pass `{ services: gw.services() }` |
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

The platform fakes apply the gateway's rules too: request shapes (`spec/platform-gateway.schema.json`, so a bad email address is `INVALID_INPUT`), limits (21 recipients is `PERMISSION_DENIED` with `details.reason: "approval_required"`; pass `approved: true` to model an Owner-approved re-run), safe mode (`safeMode: true` captures email outside `@tapaworker.in`), missing connections (`connected: { crm: false }` gives `CONFIG_MISSING`) and idempotent replay (the same `Idempotency-Key` returns the first result).

```ts
import { createFakePlatform, invokeOk } from "@tapaworker/testing";

test("emails the contact", async () => {
  const platform = createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com", firstname: "Asha" }] });
  await invokeOk(resource, "send_follow_up", { email: "asha@example.com", topic: "Quote" }, { platform });
  assert.equal(platform.email.sent[0]?.to, "asha@example.com");
});
```

### `tapaworker dev` and `tapaworker.mocks.json`

`tapaworker dev` (and the local runner whenever `env` is `local`) builds the same fakes from `tapaworker.mocks.json` in the project root, for both languages. Every section is optional:

```json
{
  "knowledge": [{"title": "Refunds", "text": "Refunds are processed within 7 days."}],
  "crm": {"contacts": [{"id": "c_1", "email": "asha@example.com", "firstname": "Asha"}], "connected": true},
  "calendar": {"slots": ["2026-12-07T04:30:00Z", "2026-12-07T05:00:00Z"]},
  "email": {"safe_mode": false},
  "resources": {"page-summary#summarize_page": {"output": {"title": "...", "summary": "..."}}},
  "platform": {"approved": false, "limits": {"email.send": {"per_call": 20, "per_day": 200}}}
}
```

Nothing is sent anywhere. After each call the runner prints what the fakes did to stderr (`[tapaworker.mocks.json] email accepted (not really sent): to asha@example.com ...`), and `tapaworker dev` shows it. State lives for one invocation.

## Python unit tests

The `tapaworker-testing` package registers a pytest plugin. Fixtures:

| Fixture | Use |
|---|---|
| `invoke(action, input, *, config=, secrets=, permissions=, context=)` | Returns an `InvokeResult`: `.assert_ok()` returns the output, `.assert_error(code)` returns the error, plus `.logs`, `.usage` and `.raw` |
| `fake_http` | Canned responses for `ctx.fetch`: `.get/.post/.put/.patch/.delete(url_or_regex, status=, json=, text=, headers=)`. Each route records `.calls`. Unmatched requests fail the test. |
| `tapaworker_config`, `tapaworker_secrets` | Defaults for every `invoke`. Override them in `conftest.py`. |
| `fake_knowledge`, `fake_resources` | Back `ctx.knowledge` (search, and `add_document` / `delete_document`: see `.added`) and `ctx.resources.invoke` (`.register(id, action, output)`, `.fail(id, action, code)`) |
| `fake_crm`, `fake_email`, `fake_calendar` | Back `ctx.crm` (`.add_contact(...)`, `.contacts`, `.notes`), `ctx.email` (`.sent`, `.captured`, `.outbox`) and `ctx.calendar` (`.add_slots(...)`, `.bookings`). All share one `fake_platform` with the gateway's request rules, limits (`approved=True` lifts them), safe mode (`safe_mode=True`) and connections (`connected={"crm": False}`) |
| `FakeGateway` | `with FakeGateway(fake_platform) as gw: gateway_services(gw.url, gw.proxy_url, gw.token)`: the fakes behind a real socket that plays the egress proxy |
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
- For workflows: `on_error` behaviour with failing mocked resources (and each branch of `when`, if you use it locally; the registry refuses `when` in this release).
- **Platform capabilities**: the happy path against the fakes, a missing permission (`PERMISSION_DENIED`), an over-limit call (`approval_required`), safe mode (`captured`), a missing connection (`CONFIG_MISSING`), and a failing dependency.

## Conformance

`spec/conformance/` holds the fixtures every SDK must pass. `tapaworker test` runs the generic ones against your resource (malformed JSON, unknown actions, missing context, permission checks...). This repository's CI also runs the full suite against both SDKs with one harness (`npm run test:conformance`), so a TypeScript resource and a Python resource behave identically on the wire: that includes the platform gateway fixtures (`spec/conformance/platform/`, the exact request each capability sends and how each gateway error maps) and the workflow template cases (`spec/conformance/workflow/templates.json`). The registry runs the same suite against your deployed function; `customRunnerTarget` in `@tapaworker/testing` lets you point it at any runner reached through an async function (see the package README).

## Try it in the portal

Open **Test area** in the [developer portal](https://developers.tapaworker.in/test) to try a version yourself before customers get it. It doesn't replace `tapaworker test` or the review.

| You published | You can | From |
|---|---|---|
| A skill, policy, role or Worker | Chat with a test Worker that has it, and see which tools it used and which rules stopped it | When the automated checks have passed (`in_review`) |
| A tool or other code | Run one action with your own input and keys, and see exactly what it answers and what it logged | When a reviewer has approved the version (`approved`). Until then, use `tapaworker test` |
| A voice | Hear it read a sentence | When the automated checks have passed (`in_review`) |

What to know about a code run:

- It reaches only the hosts in your `network.allow`.
- There is no customer behind it, so `ctx.crm`, `ctx.email`, `ctx.calendar`, `ctx.knowledge` and `ctx.resources` answer with an error. Test those with the [platform fakes](#typescript-unit-tests).
- An action that writes really writes. Use a test account of the service.
- Your keys are used for that run only. TapAworker doesn't keep them and blanks them out of the answer.
- A workflow's `run` needs a customer's workspace. Run its other actions one by one.

Each account has 20 chats, 100 runs and 30 spoken sentences per 24 hours, shared by the team. Chats close after 15 minutes without a message, and what you type isn't kept.
