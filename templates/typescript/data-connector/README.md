# {{resource_name}}

A TapAworker **data connector** over a cursor-paginated REST API. It uses a fictional API at
`api.records.example.com`; adapt the host (`network.allow` and `API` in `src/index.ts`), paths and fields.

| Action | What it does |
|---|---|
| `list` | One page of records (pass `next_cursor` back for the next page) |
| `get` | One record by id (`NOT_FOUND` if missing) |
| `search` | Records matching a name or email |
| `sync` | All records updated since a time, up to `max_pages`, with the next sync point |

`list`, `get`, `search` and `sync` are the conventional data connector action ids; keep them where they fit so
Workers and the platform can use connectors interchangeably.

## Good practice

- Use a **read-only** credential (`api_token`, a required secret). A connector that writes should be an
  integration with `internet.write` and `side_effects: write` or `external`.
- Normalise upstream records into one stable output shape (zod `Upstream` → `RecordSchema`).
- Watch the deadline in long loops: `sync` stops with `complete: false` instead of timing out.

## Develop

```bash
cp .env.example .env
tapaworker dev
tapaworker test        # unit tests use a fake fetch
tapaworker package
```
