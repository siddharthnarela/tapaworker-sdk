<!-- Replace OWNER/REPO in the badge links with your repository after you create it from this template. -->
[![tapaworker](https://github.com/OWNER/REPO/actions/workflows/tapaworker.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/tapaworker.yml)
[![TapAworker resource](https://img.shields.io/badge/TapAworker-resource-2563eb)](https://github.com/siddharthnarela/tapaworker-sdk)
[![spec 1.8](https://img.shields.io/badge/spec-1.8-informational)](https://github.com/siddharthnarela/tapaworker-sdk/tree/main/spec)

> Created from the TapAworker **Python** repository template. To make it yours:
>
> 1. Rename the resource: change `id` and `name` in `tapaworker.resource.yaml`.
> 2. Create a virtualenv and install: `python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt tapaworker-testing`.
> 3. Replace `OWNER/REPO` in the badges above.
> 4. Push. The `tapaworker` workflow validates, tests (including the security checks), builds and packages the resource on every push and pull request, and uploads the `.tapaworker.tgz`. Pushing a tag `vX.Y.Z` also submits it to the TapAworker registry for checks and review (`tapaworker publish`). That needs a developer token in the `TAPAWORKER_TOKEN` repository secret: make one in the [developer portal](https://developers.tapaworker.in) under CLI tokens.

---

# My resource

A TapAworker **tool** that analyses text: word, sentence and character counts, reading time and the most frequent words. It is pure computation: no network access and no permissions.

## Layout

| Path | What |
|---|---|
| `tapaworker.resource.yaml` | The manifest: identity, action, schemas, limits |
| `src/resource.py` | The `analyze_text` handler, with Pydantic input and output models |
| `schemas/` | JSON Schemas generated from the models (`python -m tapaworker schemas --write`) |
| `tests/` | pytest tests using the `invoke` fixture from `tapaworker-testing` |

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest                                    # unit tests + conformance suite
python -m tapaworker validate             # manifest + handler checks
python -m tapaworker invoke analyze_text --input '{"text": "Hello there. General Kenobi!"}'
python -m tapaworker_testing report --run-tests   # the review report
```

After changing a model, regenerate the schemas with `python -m tapaworker schemas --write`.
