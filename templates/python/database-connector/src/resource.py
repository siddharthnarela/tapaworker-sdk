"""{{resource_name}}: read-only SQL over PostgreSQL (psycopg) or SQLite (standard library).

Read-only is enforced twice: statements must be a single SELECT/WITH, and the connection itself is read-only
(SQLite mode=ro, PostgreSQL read-only transaction), so a crafted statement still cannot write.
Handlers are sync: database drivers block, and the SDK runs sync handlers in a worker thread with the timeout.
"""

from __future__ import annotations

import datetime as dt
import decimal
import re
import sqlite3
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from urllib.parse import unquote, urlsplit

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, InvalidInputError, Resource, TimeoutError, UpstreamError

resource = Resource()

_COMMENTS = re.compile(r"--[^\n]*|/\*.*?\*/", re.S)
_LEADING = re.compile(r"^\s*(select|with)\b", re.I)
_PARAM = re.compile(r"(?<![:\w]):([A-Za-z_]\w*)")
Scalar = str | int | float | bool | None


class ListTablesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ListTablesOutput(BaseModel):
    tables: list[str]


class QueryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sql: str = Field(
        min_length=6, max_length=10_000, description="One SELECT or WITH statement; use :name placeholders."
    )
    params: dict[str, Scalar] = Field(default_factory=dict, description="Values for the :name placeholders.")


class QueryOutput(BaseModel):
    columns: list[str]
    rows: list[list[Any]]
    row_count: int
    truncated: bool


def check_read_only(sql: str) -> str:
    """Return the statement without comments or a trailing semicolon; reject anything but one SELECT/WITH."""
    stripped = _COMMENTS.sub(" ", sql).strip().rstrip(";").strip()
    if ";" in stripped:
        raise InvalidInputError("only one statement is allowed")
    if not _LEADING.match(stripped):
        raise InvalidInputError("only SELECT and WITH ... SELECT statements are allowed")
    return stripped


def _json_value(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, decimal.Decimal):
        return float(value)
    if isinstance(value, (dt.date, dt.datetime, dt.time)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return bytes(value).hex()
    return str(value)


@contextmanager
def connect(url: str, ctx: ActionContext) -> Iterator[tuple[str, Any]]:
    parts = urlsplit(url)
    timeout_ms = max(1000, ctx.remaining_ms() - 500)
    if parts.scheme == "sqlite":
        path = unquote(parts.path[1:] if parts.path.startswith("/") else parts.path)
        try:
            conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=timeout_ms / 1000)
        except sqlite3.Error as exc:
            raise UpstreamError(f"cannot open the SQLite database: {exc}", retryable=False) from None
        deadline = ctx.remaining_seconds

        def abort_when_late() -> int:
            return 1 if deadline() <= 0.2 else 0

        conn.set_progress_handler(abort_when_late, 10_000)
        try:
            yield "sqlite", conn
        finally:
            conn.close()
    elif parts.scheme in ("postgres", "postgresql"):
        try:
            import psycopg
        except ImportError:
            raise UpstreamError(
                "PostgreSQL support needs the psycopg package (see requirements.txt)", retryable=False
            ) from None
        try:
            conn = psycopg.connect(url, connect_timeout=10, options=f"-c statement_timeout={timeout_ms}")
        except psycopg.Error as exc:
            raise UpstreamError(f"cannot connect to PostgreSQL: {type(exc).__name__}") from None
        conn.read_only = True
        try:
            yield "postgres", conn
        finally:
            conn.close()
    else:
        raise InvalidInputError("database_url must start with postgresql:// or sqlite:///")


def _execute(
    kind: str, conn: Any, sql: str, params: dict[str, Any], limit: int
) -> tuple[list[str], list[list[Any]], bool]:
    if kind == "postgres":
        sql = _PARAM.sub(r"%(\1)s", sql.replace("%", "%%"))
    cur = conn.cursor()
    try:
        cur.execute(sql, params)
        columns = [d[0] for d in cur.description or []]
        rows = cur.fetchmany(limit + 1)
    except sqlite3.OperationalError as exc:
        if "interrupted" in str(exc):
            raise TimeoutError("the query ran out of time") from None
        raise InvalidInputError(f"query failed: {exc}") from None
    except Exception as exc:
        if kind == "postgres":
            import psycopg

            if isinstance(exc, psycopg.errors.QueryCanceled):
                raise TimeoutError("the query ran out of time") from None
            if isinstance(exc, psycopg.errors.ReadOnlySqlTransaction):
                raise InvalidInputError("the statement tried to write; this connector is read-only") from None
            if isinstance(exc, psycopg.Error):
                raise InvalidInputError(f"query failed: {exc.diag.message_primary or type(exc).__name__}") from None
        raise
    finally:
        cur.close()
    truncated = len(rows) > limit
    return columns, [[_json_value(v) for v in row] for row in rows[:limit]], truncated


@resource.action("list_tables")
def list_tables(input: ListTablesInput, ctx: ActionContext) -> ListTablesOutput:
    with connect(ctx.secrets.require("database_url"), ctx) as (kind, conn):
        if kind == "sqlite":
            sql = "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
        else:
            sql = (
                "SELECT table_schema || '.' || table_name FROM information_schema.tables "
                "WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"
            )
        _, rows, _ = _execute(kind, conn, sql, {}, 10_000)
    return ListTablesOutput(tables=[r[0] for r in rows])


@resource.action("query")
def query(input: QueryInput, ctx: ActionContext) -> QueryOutput:
    sql = check_read_only(input.sql)
    limit = int(ctx.config.get("max_rows", 500))
    with connect(ctx.secrets.require("database_url"), ctx) as (kind, conn):
        columns, rows, truncated = _execute(kind, conn, sql, input.params, limit)
    ctx.logger.info("query ran", rows=len(rows), truncated=truncated)
    return QueryOutput(columns=columns, rows=rows, row_count=len(rows), truncated=truncated)
