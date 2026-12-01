# {{resource_name}}

A TapAworker **data connector** for SQL databases: PostgreSQL (via `psycopg`) and SQLite (standard library).

- `list_tables` lists readable tables and views. `query` runs one parameterised `SELECT`/`WITH` with `:name` placeholders.
- **Read-only, enforced twice.** Statements are checked: a single statement, starting with SELECT or WITH, with comments stripped. The connection is also read-only (SQLite `mode=ro`, a PostgreSQL read-only transaction), so even a crafted statement cannot write.
- The connection URL is a **secret** (`auth.type: basic`, because the credentials are inside the URL), so it is redacted from every log and error. Give the connector a database user with read-only grants.
- Queries stop at the invocation deadline (PostgreSQL `statement_timeout`, SQLite progress handler), and results are capped at `max_rows`.
- The handlers are **sync**, because database drivers block. The SDK runs them in a worker thread and still enforces the timeout.

The platform allows network egress to the host in `database_url` for resources holding `database.*` permissions.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest    # tests use a temporary SQLite database
python -m tapaworker invoke query --input '{"sql": "SELECT 1 AS one"}'
```
