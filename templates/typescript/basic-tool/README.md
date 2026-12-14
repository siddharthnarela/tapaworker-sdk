# {{resource_name}}

A TapAworker **tool** that analyses text: word, sentence and character counts, reading time and the most
frequent words. It is pure computation, so it needs no permissions and no network access.

## Actions

| Action | What it does |
|---|---|
| `analyze_text` | Counts words, sentences and characters, estimates reading time, lists the top words |

## Develop

```bash
npm install           # the SDK, types and test helpers; commit package-lock.json
tapaworker dev        # watch + playground at http://localhost:4799
tapaworker test       # standard test report: READY FOR REVIEW / NOT READY
tapaworker package    # dist/{{resource_id}}-0.1.0.tapaworker.tgz
```

`npm run typecheck` checks the types. The dependency audit in `tapaworker test` needs `package-lock.json`.

## Files

| Path | Purpose |
|---|---|
| `tapaworker.resource.yaml` | The manifest: identity, actions, permissions, limits |
| `schemas/` | JSON Schemas for each action's input and output |
| `src/index.ts` | The code: `Resource.create({ actions: { ... } })` |
| `tests/` | `node:test` tests using `@tapaworker/testing` |

Keep the zod schemas in `src/index.ts` and the JSON Schemas in `schemas/` in sync; `tapaworker test` warns
when their fields differ.
