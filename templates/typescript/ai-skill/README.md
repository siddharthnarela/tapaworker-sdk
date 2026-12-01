# {{resource_name}}

A TapAworker **skill**: know-how a Worker follows (`SKILL.md`) plus actions that support it.

| Part | What it is |
|---|---|
| `SKILL.md` | Instructions the Worker follows when answering customer questions |
| `classify_intent` | Deterministic keyword classifier (pure computation) |
| `find_answer` | Grounded lookup in the workspace knowledge base (`knowledge.read`) |

A skill can also be **content-only**: delete `runtime`, `actions`, `src/` and `tests/`, set `permissions: []`,
and keep `instructions: SKILL.md`.

## Knowledge locally

On the platform, `ctx.knowledge.search` searches the installing workspace's knowledge base. For `tapaworker dev`,
`tapaworker.mocks.json` provides sample documents (the runner reads it only when `env` is `local`). Unit tests pass documents directly: `invoke(resource, "find_answer", input, { knowledge })`.

## Develop

```bash
tapaworker dev
tapaworker test       # runs classify_intent's examples and the unit tests
tapaworker package
```
