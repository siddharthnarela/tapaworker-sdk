# {{resource_name}}

A TapAworker **data connector** that reads contact records from a REST source. It ships pointed at [JSONPlaceholder](https://jsonplaceholder.typicode.com), a public test API, so it works out of the box.

- It uses the conventional connector actions: `list` (paginated, with `next_page`), `get` and `search`.
- It is written in plain **JSON Schema** style: the schemas live in `schemas/`, handlers take and return dicts, and the SDK validates both directions. Compare the Pydantic style in the other templates.
- `to_record` maps the source's shape to a stable record shape, so Workers see the same fields even if the source changes.

## Adapt it

1. Change `BASE_URL` and `network.allow` to your API host.
2. If your API needs a key, add a secret configuration entry and `auth.type: api_key`. See the api-integration template.
3. Update `to_record` and `schemas/*.json` to match your records.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest
TAPAWORKER_LIVE=1 pytest -m tapaworker_live
```
