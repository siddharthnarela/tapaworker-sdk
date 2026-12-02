# tapaworker-testing

Test tools for TapAworker resources written in Python. Installing the package registers a pytest plugin.

```python
def test_forecast(invoke, fake_http):
    fake_http.get("https://api.open-meteo.com/v1/forecast", json={...})
    out = invoke("get_forecast", {"latitude": 19.07, "longitude": 72.88}).assert_ok()
    assert out["daily"]


def test_needs_permission(invoke):
    invoke("get_forecast", {...}, permissions=[]).assert_error("PERMISSION_DENIED")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()  # the spec's generic invoke fixtures, through the real runner
```

## Fixtures

| Fixture | |
|---|---|
| `invoke(action, input, *, config, secrets, permissions, context)` | Runs the action in-process through the SDK engine and returns an `InvokeResult` (`.ok`, `.output`, `.error_code`, `.logs`, `.usage`, `.assert_ok()`, `.assert_error(code)`). `permissions` defaults to the action's own. |
| `tapaworker_config`, `tapaworker_secrets` | Defaults for every invoke. Override them in `conftest.py`. |
| `fake_http` | Canned HTTP responses for `ctx.fetch` (`.get/.post/.add(method, url_or_regex, json=..., status=..., handler=...)`, `.requests`, `route.calls`). A request with no matching route fails the test. |
| `fake_knowledge` | In-memory knowledge base behind `ctx.knowledge.search` (`.add(text, source=...)`) and `add_document` / `delete_document` (`.added`, `.deleted`). |
| `fake_resources` | Other registry resources for `ctx.resources.invoke` and workflow steps (`.register(id, action, output_or_fn)`, `.fail(id, action, code)`, `.refs`). |
| `fake_crm`, `fake_email`, `fake_calendar` | Views of one `fake_platform` (a `tapaworker.fake_platform.FakePlatform`) behind `ctx.crm`, `ctx.email` and `ctx.calendar`: `.add_contact(...)`, `.contacts`, `.notes`; `.sent`, `.captured`, `.outbox`; `.add_slots(...)`, `.bookings`. The gateway's request rules, limits (`approved=True`), safe mode (`safe_mode=True`) and connections (`connected={"crm": False}`) apply. |
| `FakeGateway(platform)` | The fakes on a real socket that plays the egress proxy: `gateway_services(gw.url, gw.proxy_url, gw.token)`. |
| `harness` | The `ResourceHarness`: `.manifest`, `.module` (your entry module), `.ainvoke(...)` for async tests. |
| `mock_context(action, ...)` | A real `ActionContext` for unit-testing helpers. |
| `tapaworker_conformance` | Runs `spec/conformance/invoke/generic` against the project through `python -m tapaworker.runner`. |

**Network guard.** While `harness` is active, real HTTP through httpx is blocked, and hosts outside `network.allow` raise `PERMISSION_DENIED`. Mark a test `@pytest.mark.tapaworker_live` and set `TAPAWORKER_LIVE=1` to make real calls to allowlisted hosts.

## Review report

```bash
python -m tapaworker_testing report --run-tests --json .tapaworker/test-results.json
pytest --tapaworker-report=.tapaworker/test-results.json
```

The report has seven sections: Manifest Validation, Action Registration, Input Validation, Output Validation, Permission Validation, Security Checks and Execution Tests. It ends with **READY FOR REVIEW** or **NOT READY**, and the command exits non-zero when not ready. The JSON follows `tapaworker.test-report/1` (see `spec/artifact.md`) and goes into the package artifact as `test-results.json`.

Other commands: `python -m tapaworker_testing conformance --project .`, plus `render_template(src, dest, values)` to render a starter template.

Supports Python 3.11-3.13. Versions track `tapaworker-resource-sdk`.
