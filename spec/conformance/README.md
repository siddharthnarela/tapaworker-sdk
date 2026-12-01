# Conformance suite

Every implementation of the spec, meaning both SDKs, the CLI and the platform validator, MUST pass these fixtures.

## Manifest fixtures

- `manifests/valid/*.yaml`: each MUST validate with no errors (warnings are allowed). Validate in **manifest mode**: path-based schemas and other file references are not resolved, so the `file_not_found` rule and the object/JSON Schema checks on path-based schemas are skipped.
- `manifests/invalid/*.yaml`: each MUST fail. The first line is `# expected_error: <code>`, and that code MUST be among the reported error codes. The second line, `# reason:`, explains the failure. The codes are listed in SPEC.md §2.8.

## Invoke fixtures

Each `invoke/**/*.json` file has this shape:

```json
{
  "name": "echo-ok",
  "description": "...",
  "target": "conformance-resource | any",
  "requires": ["actions", "permissioned_action"],
  "request": { "...": "a tapaworker.invoke/1 or tapaworker.describe/1 request" },
  "raw_stdin": "sent verbatim instead of request (malformed input tests)",
  "expect": { "...": "see below" }
}
```

A harness sends `request` (serialised as JSON) or `raw_stdin` to the runner's stdin. It then checks that stdout holds one JSON document that validates against `invoke-response.schema.json` (or the describe response schema), and checks every key in `expect`:

| `expect` key | Check |
|---|---|
| `status`, `invocation_id`, `protocol` | equal |
| `error.code`, `error.retryable` | equal |
| `output` | deep-equal |
| `manifest` | every given key is equal in the describe response's manifest |
| `inline_schemas: true` | every action's `input_schema` and `output_schema` in the describe manifest is an object |
| `not_contains: [s, ...]` | the raw stdout text contains none of the strings (secret leakage) |
| `min_logs: n` | the response has at least n log entries |
| `usage_external_calls: n` | `usage.external_calls` is absent or equals n |

### Substitution tokens

Before sending a request, the harness replaces any string value that **equals** a token:

| Token | Replaced with |
|---|---|
| `$RESOURCE_ID`, `$RESOURCE_VERSION` | the project manifest's id and version |
| `$FIRST_ACTION` | the id of the first action |
| `$PERMISSIONED_ACTION` | the id of the first action that has at least one permission |
| `$ALL_PERMISSIONS` | the manifest's top-level permissions |
| `$REQUIRED_CONFIG` / `$REQUIRED_SECRETS` | an object with `"conformance-value"` for every required non-secret / secret key |
| `$NOW+<ms>` / `$NOW-<ms>` | the current Unix epoch milliseconds plus/minus `<ms>`, as an integer |

When the project has no actions, the harness skips a fixture whose `requires` contains `actions`. When the project has no action with permissions, it skips a fixture whose `requires` contains `permissioned_action`.

### Targets

- `invoke/generic/`: target `any`. Run against **every** project, including every template.
- `invoke/conformance/`: target `conformance-resource`. Run against the conformance resource built with the SDK under test.

## The conformance resource

`resources/conformance-resource.yaml` is the language-neutral manifest. Each SDK keeps an implementation in `resources/<language>/` (a `tapaworker.resource.yaml`, which is that manifest plus `runtime`, and the code). The actions behave as follows:

| Action | Behaviour |
|---|---|
| `echo` | `message` repeated `repeat` times (default 1), joined by one space; `length` = character count of that string; `greeting` = `config.greeting` |
| `fail` | raises the SDK error for `code` with `message` and the code's default `retryable` |
| `bad_output` | returns `{"ok": "yes"}` |
| `sleep` | waits `ms` milliseconds without blocking the timeout mechanism, returns `{"slept_ms": ms}` |
| `use_secret` | `token = secrets.require("api_token")`; logs `info` with the message `"using token " + token`; returns `{"echo": "token=" + token}` |
| `crash` | raises a plain (non-SDK) exception whose message is `"boom " + secrets.get("api_token")` |
| `fetch` | `ctx.fetch(method ?? "GET", url)` and returns `{"status": response.status}` |

The negative `fetch` fixtures never reach the network: each one must fail inside `ctx.fetch` (or before it) with no request sent.
