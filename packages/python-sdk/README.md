# tapaworker-resource-sdk

**Write tools that AI Workers can use, in Python.**

On [TapAworker](https://tapaworker.in), businesses hire AI Workers. When a Worker has to look something up or do something in another service, it uses a tool. You write the tool with this package, and the platform runs it. It follows [spec 1.12](https://github.com/siddharthnarela/tapaworker-sdk/blob/main/spec/SPEC.md), as the TypeScript SDK does.

Not on PyPI yet: until it is, install it [from a release](https://github.com/siddharthnarela/tapaworker-sdk/blob/main/docs/quickstart.md#python-packages).

```bash
pip install tapaworker-resource-sdk        # import name: tapaworker
pip install tapaworker-testing             # pytest fixtures, fakes, conformance, review report
```

## A resource in 20 lines

`tapaworker.resource.yaml` declares the resource and its actions (see the templates for complete examples). `src/resource.py` implements them:

```python
from pydantic import BaseModel
from tapaworker import ActionContext, Resource

resource = Resource()  # the loader binds tapaworker.resource.yaml to it


class In(BaseModel):
    city: str


class Out(BaseModel):
    summary: str


@resource.action("get_forecast")
async def get_forecast(input: In, ctx: ActionContext) -> Out:
    resp = await ctx.fetch(
        "https://api.open-meteo.com/v1/forecast",
        params={"latitude": 19.07, "longitude": 72.88, "current": "temperature_2m"},
    )
    ctx.logger.info("fetched", city=input.city)
    return Out(summary=f"{resp.json()['current']['temperature_2m']}°C")
```

- **Handlers** can be sync or async, and take `(input, ctx)` in any order: the context parameter is recognised by its `ActionContext` annotation or its name `ctx`/`context`. A Pydantic type hint parses the input and serialises the output; plain `dict`s work too. Either way, the manifest's JSON Schemas are enforced on both input and output.
- **Schemas from models.** `python -m tapaworker schemas --write` writes the JSON Schemas generated from your models into the schema files the manifest references. The review report warns when they drift.
- **Code-first.** `Resource.create(id=..., name=..., ...)` plus metadata in `@resource.action(...)` builds the manifest in code. `resource.to_yaml()` writes it out.

## ActionContext

| | |
|---|---|
| `ctx.workspace_id`, `department_id`, `worker_id`, `task_id`, `call_id`, `locale`, `timezone`, `env`, `trace_id` | who is calling |
| `ctx.permissions`, `ctx.has_permission(p)` | granted ∩ declared by this action (implied permissions expanded) |
| `ctx.remaining_ms()` | time left before the timeout/deadline |
| `ctx.config.get(k)` / `.require(k)` | non-secret configuration, with manifest defaults |
| `ctx.secrets.get(k)` / `.require(k)` | secrets, redacted from logs, errors and output |
| `ctx.logger.info(msg, **fields)` | structured logs, returned in the response |
| `await ctx.fetch(url, method=..., ...)` / `ctx.fetch_sync(...)` | httpx request that enforces `network.allow` and `internet.*` (redirects included); maps 401/403/404/429/5xx/timeouts to standard errors |
| `await ctx.knowledge.search(q)`, `add_document(title, text)`, `delete_document(id)` | workspace knowledge base (`knowledge.read` / `knowledge.write`) |
| `await ctx.crm.contacts.search(email=...)`, `.get(id)`, `.upsert(records)`, `ctx.crm.notes.create(contact_id, body)` | the workspace CRM (`crm.read` / `crm.write`) |
| `await ctx.email.send(to, subject, text)` | email, one copy per recipient (`email.send`) |
| `await ctx.calendar.availability(start, end)`, `.bookings.create(start, attendee)`, `.bookings.cancel(uid)` | the workspace calendar (`calendar.read` / `calendar.write`) |
| `await ctx.resources.invoke(id, action, input)` | a resource declared in `dependencies.resources` |

Each platform capability checks its permission locally, then calls the platform gateway (SPEC §3.4); the runtime wires
it with `tapaworker.gateway_services(url, proxy_url, token)`.

## Errors

Raise `InvalidInputError`, `PermissionDeniedError`, `ConfigMissingError`, `UnauthorizedError`, `NotFoundError`, `RateLimitedError`, `UpstreamError`, `TimeoutError` or `InternalError` (all subclasses of `TapaworkerError`). The SDK maps each one to its spec error code, with the default `retryable` flag. An unexpected exception becomes `INTERNAL`, and its message is hidden outside `env: local`. For retries inside an action, use `retry_async(fn, attempts=3, ctx=ctx)` or the `@retry()` decorator. They retry only retryable errors, and never past the deadline.

## Commands

```bash
python -m tapaworker.runner --project .      # runner protocol: one JSON request on stdin, one response on stdout
python -m tapaworker validate [--json]       # manifest (schema + semantic rules) + handler registration
python -m tapaworker describe                # resolved manifest (tapaworker.describe/1)
python -m tapaworker docs --out docs/ACTIONS.md
python -m tapaworker schemas [--write]
python -m tapaworker invoke ACTION --input '{...}'   # local call using config.yaml and .env
```

## Compatibility policy

- **Python 3.11, 3.12 and 3.13** are supported and tested. A Python version is dropped only in a new SDK minor (while 0.x) or major (from 1.0) release, and no earlier than six months after its upstream end of life.
- SDK `0.x` implements resource spec `1.x` (`tapaworker.SPEC_VERSION`) and protocol `tapaworker.invoke/1`. Any manifest with `schema_version: "1.0"` keeps working on every SDK that implements spec 1.x.
- Runtime dependencies: `pydantic` 2, `jsonschema` 4, `PyYAML` 6, `httpx`. The package is typed (`py.typed`) and checked with `mypy --strict`.
- Until 1.0, breaking API changes come with a minor version bump and a changelog entry.
