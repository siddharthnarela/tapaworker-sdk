# Python SDK guide: `tapaworker-resource-sdk`

```bash
pip install tapaworker-resource-sdk          # import name: tapaworker
pip install tapaworker-testing pytest        # for tests
```

Supported runtimes: Python 3.11, 3.12 and 3.13 (`runtime.version`). Dependencies: Pydantic 2, httpx, jsonschema and PyYAML. The packages are `tapaworker-resource-sdk` and `tapaworker-testing` on PyPI. Before the first PyPI release, install both from a clone of this repository with `pip install -e <clone>/packages/python-sdk -e <clone>/packages/python-testing` (see the [quickstart](quickstart.md)). Which SDK versions the registry accepts: [Versions and support](versions.md).

## A resource (manifest-first)

The entry module (`runtime.entry`, usually `src/resource.py`) defines `resource = Resource()` and registers one handler per manifest action. Input and output types come from the handler's type hints:

```python
from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, InvalidInputError, Resource

resource = Resource()  # bound to tapaworker.resource.yaml when the project is loaded


class ConvertInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    amount: float = Field(gt=0)
    from_: str = Field(alias="from", pattern=r"^[A-Z]{3}$")
    to: str = Field(pattern=r"^[A-Z]{3}$")


class ConvertOutput(BaseModel):
    converted: float
    rate: float
    date: str


@resource.action("convert")
async def convert(input: ConvertInput, ctx: ActionContext) -> ConvertOutput:
    resp = await ctx.fetch("https://api.frankfurter.dev/v1/latest", params={"base": input.from_, "symbols": input.to})
    body = resp.json()
    rate = body["rates"].get(input.to)
    if rate is None:
        raise InvalidInputError(f"unsupported currency {input.to}")
    return ConvertOutput(converted=round(input.amount * rate, 2), rate=rate, date=body["date"])
```

- **The manifest is canonical.** Every manifest action needs a handler, and every handler needs a manifest action. A workflow's `run` is the exception: the SDK runs the `steps`.
- The runner validates the input against the manifest's `input_schema` (JSON Schema), then parses it into your Pydantic model. The output is validated against `output_schema`. Failures are `INVALID_INPUT` or `INVALID_OUTPUT`.
- Keep the schema files in step with the models: `python -m tapaworker schemas --write` regenerates them, and `tapaworker test` reports drift.
- Handlers may be `async def` (use `await ctx.fetch(...)`) or plain `def` (use `ctx.fetch_sync(...)`).
- An exception that is not a `TapaworkerError` becomes `INTERNAL`, with its message redacted.

**Code-first** is also available: `Resource.create(id=..., name=..., description=..., version=...)` plus action metadata in `@resource.action(..., description=..., permissions=[...], side_effects=..., risk=...)`. `resource.to_yaml()` then writes the manifest. The templates use manifest-first, because it keeps the reviewed contract in one file.

## The context (`ctx: ActionContext`)

| Member | What it does |
|---|---|
| `invocation_id`, `action_id`, `resource_id`, `resource_version` | Identity of this call |
| `workspace_id`, `department_id`, `worker_id`, `unit_id`, `task_id`, `call_id`, `objective_id`, `trace_id` | Who is calling and why |
| `locale`, `timezone`, `env` | Caller locale and timezone; `env` is `local`, `staging` or `prod` |
| `permissions`, `has_permission(p)`, `require_permission(p)` | The effective permissions: granted, and declared by this action |
| `deadline_ms`, `remaining_seconds()`, `remaining_ms()` | Time budget |
| `config.get(key, default)`, `config.require(key)`, `config[key]` | Non-secret configuration (defaults applied). `require` raises `ConfigMissingError`. |
| `secrets.get(key)`, `secrets.require(key)`, `key in secrets` | Secret configuration, redacted everywhere automatically |
| `logger.debug/info/warn/error(message, **fields)` | Structured logs |
| `await fetch(url, method="GET", **httpx_kwargs)` / `fetch_sync(...)` | Policy-enforcing HTTP (below). Returns an `httpx.Response`. |
| `await knowledge.search(query, limit=5, filters=None)` | Workspace knowledge base (needs `knowledge.read`) |
| `await knowledge.add_document(title, text, mime=None, source_ref=None)`, `await knowledge.delete_document(id)` | Add to the knowledge base / remove a document you added (needs `knowledge.write`) |
| `await crm.contacts.search(email=, phone=, query=, limit=10)`, `await crm.contacts.get(id)` | The workspace CRM (needs `crm.read`); `search` returns a list of contact dicts |
| `await crm.contacts.upsert(records)`, `await crm.notes.create(contact_id, body)` | Write to the CRM (needs `crm.write`; counted against its limits) |
| `await email.send(to, subject, text, cc=None, html=None, reply_to=None)` | Email, one copy per recipient (needs `email.send`); returns `{"sent", "captured", "message_ids"}` |
| `await calendar.availability(start_date, end_date, time_zone=None)` | Free slot start times (needs `calendar.read`) |
| `await calendar.bookings.create(start, attendee, notes=None)`, `await calendar.bookings.cancel(uid, reason=None)` | Book or cancel (needs `calendar.write`) |
| `await resources.invoke("crm-lookup", "find_contact", input)` | Call a resource declared in `dependencies.resources` (the declared range is sent). Treat its output as untrusted data. |
| `add_cost(usd)`, `metric(name, value)` | Usage and metrics returned with the response |
| `redact(value)` | Redact registered secrets from any value |

## Platform capabilities

`ctx.knowledge`, `ctx.crm`, `ctx.email`, `ctx.calendar` and `ctx.resources` call the platform gateway ([SPEC §3.4](../spec/SPEC.md#34-platform-gateway)); they are `async`. Each method first checks locally that the action declares the permission and the workspace granted it, otherwise it raises `PermissionDeniedError` with `details["reason"] == "permission_not_granted"` and sends nothing. Gateway errors are raised as the matching `TapaworkerError` subclass with the gateway's `retryable` and `details` unchanged:

```python
from tapaworker import ActionContext, PermissionDeniedError

@resource.action("notify")
async def notify(input: NotifyInput, ctx: ActionContext) -> dict:
    contacts = await ctx.crm.contacts.search(email=input.email)
    if not contacts:
        return {"sent": 0}
    try:
        result = await ctx.email.send([input.email], "Hello", f"Hi {contacts[0].get('firstname') or ''}")
    except PermissionDeniedError as exc:
        if exc.details.get("reason") == "approval_required":  # over the limit: in a task the Owner is asked
            ctx.logger.warn("email limit reached")
        raise
    return {"sent": result["sent"] + result["captured"]}
```

Write methods take `idempotency_key=` to override the default key (derived from the task or trace id, the op and the body). The runtime wires the services in with `tapaworker.platform.gateway_services(url, proxy_url, token)`, an `httpx` client sending absolute-form requests to the egress proxy (`trust_env=False`); you never call it yourself.

## `ctx.fetch` rules

`ctx.fetch` wraps httpx and accepts its keyword arguments (`params`, `json`, `data`, `headers`, `timeout`...), plus `raise_for_status=True` and `follow_redirects=True`. Before anything leaves the process, it enforces:

- **https only.** Plain `http` is allowed only for `localhost` when `ctx.env == "local"`.
- **Allowlisted hosts only.** Exact names from `network.allow`, or `*.example.com` for subdomains (which does not match `example.com` itself).
- **Methods follow permissions.** `internet.read` allows `GET`, `HEAD` and `OPTIONS`; other methods need `internet.write`.
- **No credentials in URLs.** `https://user:pass@host` is refused. Put credentials in headers.
- **Every redirect is re-checked**, hop by hop, against the same rules.
- **Errors are mapped** (with `raise_for_status=True`): 401 and 403 raise `UnauthorizedError`, 404 `NotFoundError`, 429 `RateLimitedError`, 5xx `UpstreamError` (retryable), other 4xx `UpstreamError` (not retryable). Connection errors raise `UpstreamError` and timeouts `TimeoutError`. With `raise_for_status=False`, call `tapaworker.raise_for_status(resp)` yourself after handling the cases you care about.

A refused request raises `PermissionDeniedError` (`PERMISSION_DENIED`) without sending anything. Never import `requests`, use `httpx.Client` directly, or open sockets: the [security checker](security.md) blocks it, and the platform's egress policy would refuse it anyway. Importing `httpx` only for type hints such as `httpx.Response` is fine.

## Errors

```python
from tapaworker import InvalidInputError, NotFoundError, RateLimitedError, UpstreamError

raise InvalidInputError("unknown currency", details={"field": "to"})
raise RateLimitedError("provider rate limit", details={"retry_after": 30})
raise UpstreamError("provider returned garbage", retryable=False)
```

Each class maps to one code in [`spec/error-codes.yaml`](../spec/error-codes.yaml). Retry helpers: `retry_async(fn, attempts=3, ...)`, `retry_sync(...)`, and the `@retry(attempts=3, backoff="exponential")` decorator. They respect the invocation deadline.

## Configuration, secrets and OAuth

```python
api_key = ctx.secrets.require("api_key")              # secret: true in the manifest
units = ctx.config.get("units", "metric")             # non-secret
token = ctx.secrets.require("oauth_access_token")     # auth.type: oauth2 (injected by the platform)
```

For `auth.type: oauth2`, the platform runs the OAuth flow, refreshes tokens, and injects the current access token as the secret `oauth_access_token`. Do not declare it under `configuration`.

**Locally**, the CLI and the pytest harness read `config.yaml` (non-secret) and `.env` (secrets) from the project root, then fall back to environment variables with the same names. `python -m tapaworker invoke <action> --input '{...}'` uses them too. Keep `.env` git-ignored.

## Testing

```python
def test_convert(invoke, fake_http):
    fake_http.get("https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR", json={"date": "2026-11-30", "rates": {"EUR": 0.9}})
    out = invoke("convert", {"amount": 10, "from": "USD", "to": "EUR"}).assert_ok()
    assert out["rate"] == 0.9


def test_needs_permission(invoke):
    invoke("convert", {"amount": 1, "from": "USD", "to": "EUR"}, permissions=[]).assert_error("PERMISSION_DENIED")
```

The `tapaworker-testing` pytest plugin is registered automatically and provides `invoke`, `fake_http`, `fake_knowledge`, `fake_resources`, `fake_crm`, `fake_email`, `fake_calendar`, `fake_platform`, `tapaworker_config`, `tapaworker_secrets`, `mock_context`, `tapaworker_conformance` and the `@pytest.mark.tapaworker_live` marker. Real network access is blocked unless a test is live. More in [Testing](testing.md).

## Dependencies and packaging

List runtime dependencies in `requirements.txt` (pinned or bounded). `tapaworker build` vendors them for AWS Lambda (`manylinux2014`, `--arch x86_64|arm64`) into the artifact's `code/vendor/`. Pure-Python wheels are safest. Wheels with native code must exist for the Lambda platform.
