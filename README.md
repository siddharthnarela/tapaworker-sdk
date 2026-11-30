# TapAworker SDK

Build capabilities ("resources") for TapAworker Workers in **TypeScript** or **Python**, with one CLI: `tapaworker`.

This repository holds the public developer toolkit:

| Path | What |
|---|---|
| `spec/` | The universal resource specification: `tapaworker.resource.yaml` manifest schema, invocation protocol, lifecycle and versioning rules |
| `packages/manifest` | `@tapaworker/manifest`: manifest schema + validator (TypeScript) |
| `packages/resource-sdk` | `@tapaworker/resource-sdk`: build resources in TypeScript |
| `packages/testing` | `@tapaworker/testing`: test helpers for TypeScript resources |
| `packages/cli` | `@tapaworker/cli`: the `tapaworker` command |
| `packages/python-sdk` | `tapaworker-resource-sdk` (PyPI, import `tapaworker`): build resources in Python |
| `packages/python-testing` | `tapaworker-testing` (PyPI): test helpers for Python resources |
| `templates/` | Starter projects for both languages |
| `examples/` | Complete example resources |
| `docs/` | Guides and references |

The TapAworker platform (registry, review, runtime) is separate; using published resources requires a TapAworker account and permissions.

Licensed under Apache-2.0.
