# {{resource_name}}

A TapAworker **data connector** for SQL databases, read-only and parameterised.

Resources run in an isolated runtime without raw sockets, so they reach databases through an **HTTPS SQL
gateway**: a serverless database HTTP endpoint, or a small service you run in front of the database. The
template assumes a simple gateway contract (see `src/index.ts`); adapt `GATEWAY`, `network.allow` and `query()`
to yours.

| Action | What it does |
|---|---|
| `list_tables` | Tables visible to the read-only user |
| `run_query` | One read-only `SELECT`/`WITH` query with `$1, $2, ...` parameters |

## Safety

1. Give the gateway a **read-only database user**. This is the real protection.
2. `run_query` also rejects anything but a single `SELECT`/`WITH` statement (`src/sql.ts`) with `INVALID_INPUT`,
   before any request is sent.
3. Values always travel as `params`, never inside the SQL text.
4. `max_rows` caps result size.

## Configuration

| Key | Secret | Required | Purpose |
|---|---|---|---|
| `gateway_token` | yes | yes | Token for the read-only user |
| `database` | no | yes | Database name |
| `max_rows` | no | no | Row cap per query (default 500) |

## Develop

```bash
cp .env.example .env && cp config.example.yaml config.yaml
tapaworker dev
tapaworker test          # unit tests use a fake gateway
tapaworker package
```
