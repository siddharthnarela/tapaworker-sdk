<!-- Replace OWNER/REPO in the badge links with your repository after you create it from this template. -->
[![tapaworker](https://github.com/OWNER/REPO/actions/workflows/tapaworker.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/tapaworker.yml)
[![TapAworker resource](https://img.shields.io/badge/TapAworker-resource-2563eb)](https://github.com/siddharthnarela/tapaworker-sdk)
[![spec 1.0](https://img.shields.io/badge/spec-1.0-informational)](https://github.com/siddharthnarela/tapaworker-sdk/tree/main/spec)

> Created from the TapAworker **TypeScript** repository template. To make it yours:
>
> 1. Rename the resource: change `id` and `name` in `tapaworker.resource.yaml` and `name` in `package.json`.
> 2. Run `npm install` and commit `package-lock.json`: CI installs with `npm ci`, and the dependency audit needs the lockfile.
> 3. Replace `OWNER/REPO` in the badges above.
> 4. Push. The `tapaworker` workflow validates, tests (including the security checks), builds and packages the resource on every push and pull request, and uploads the `.tapaworker.tgz`. Pushing a tag `vX.Y.Z` also runs `tapaworker publish --channel staging`, which reports "registry not available yet" until the TapAworker registry launches. Add a `TAPAWORKER_TOKEN` repository secret once you have a token.

---

# My resource

A TapAworker **tool** that analyses text: word, sentence and character counts, reading time and the most
frequent words. It is pure computation, so it needs no permissions and no network access.

## Actions

| Action | What it does |
|---|---|
| `analyze_text` | Counts words, sentences and characters, estimates reading time, lists the top words |

## Develop

```bash
tapaworker dev        # watch + playground at http://localhost:4799
tapaworker test       # standard test report: READY FOR REVIEW / NOT READY
tapaworker package    # dist/my-resource-0.1.0.tapaworker.tgz
```

`npm install` is optional while the SDK packages are unpublished: the CLI supplies `@tapaworker/resource-sdk`
and `@tapaworker/testing` when they are not installed. Install them (and run `npm run typecheck`) for editor types.

## Files

| Path | Purpose |
|---|---|
| `tapaworker.resource.yaml` | The manifest: identity, actions, permissions, limits |
| `schemas/` | JSON Schemas for each action's input and output |
| `src/index.ts` | The code: `Resource.create({ actions: { ... } })` |
| `tests/` | `node:test` tests using `@tapaworker/testing` |

Keep the zod schemas in `src/index.ts` and the JSON Schemas in `schemas/` in sync; `tapaworker test` warns
when their fields differ.
