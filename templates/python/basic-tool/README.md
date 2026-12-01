# {{resource_name}}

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
