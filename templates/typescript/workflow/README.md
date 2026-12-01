# {{resource_name}}

A TapAworker **workflow**: `steps` in `tapaworker.resource.yaml` define what its `run` action does.

```
normalise (action:normalise_lead) → lookup (crm-lookup@^1.2.0#find_contact, on_error: continue) → greet (action:compose_greeting)
```

- `action:<id>` steps run this resource's own helper actions in process (implemented in `src/index.ts`).
- `<resource>@<range>#<action>` steps call another registry resource, which must be listed in
  `dependencies.resources`. The platform runs it with the workspace's grants.
- `with` values are templates: `{{ input.x }}`, `{{ steps.<id>.output.x }}`, `{{ config.k }}`. A value that is
  exactly one template keeps its JSON type; a missing path is `null`.
- `when` (optional) skips a step: e.g. `when: steps.lookup.status == "ok"`.
- `on_error`: `fail` (default), `continue`, or `retry` (uses `execution.retries`).
- The output of `run` is the output of the last step that succeeded, validated against `run`'s `output_schema`.

## Locally

The CRM resource does not exist on your machine. `tapaworker dev` answers `crm-lookup#find_contact` from
`tapaworker.mocks.json`; unit tests pass mocks with `invoke(..., { resources: { ... } })`.

```bash
tapaworker dev
tapaworker test
tapaworker package
```
