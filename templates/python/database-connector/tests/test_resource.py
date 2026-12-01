import sqlite3


def test_list_tables(invoke):
    assert invoke("list_tables", {}).assert_ok() == {"tables": ["big_orders", "customers", "orders"]}


def test_query_with_named_params(invoke):
    out = invoke(
        "query", {"sql": "SELECT id, total FROM orders WHERE customer_id = :cid ORDER BY id", "params": {"cid": 42}}
    ).assert_ok()
    assert out == {"columns": ["id", "total"], "rows": [[1, 99.5], [2, 250]], "row_count": 2, "truncated": False}


def test_rows_are_capped_by_max_rows(invoke):
    out = invoke("query", {"sql": "SELECT id FROM orders ORDER BY id"}, config={"max_rows": 2}).assert_ok()
    assert out["row_count"] == 2 and out["truncated"] is True


def test_writes_are_rejected_before_execution(invoke):
    for sql in ("DELETE FROM orders", "UPDATE orders SET total = 0", "SELECT 1; DROP TABLE orders"):
        invoke("query", {"sql": sql}).assert_error("INVALID_INPUT")


def test_connection_is_read_only_even_if_the_check_is_bypassed(harness, mock_context, tapaworker_secrets):
    ctx = mock_context("query", secrets=tapaworker_secrets)
    with harness.module.connect(tapaworker_secrets["database_url"], ctx) as (_, conn):
        try:
            conn.execute("INSERT INTO customers VALUES (1, 'x')")
            raise AssertionError("write succeeded")
        except sqlite3.OperationalError as exc:
            assert "readonly" in str(exc)


def test_comments_cannot_hide_a_second_statement(invoke):
    invoke("query", {"sql": "SELECT 1 /* ; */ ; DELETE FROM orders"}).assert_error("INVALID_INPUT")


def test_sql_errors_are_invalid_input(invoke):
    invoke("query", {"sql": "SELECT nope FROM orders"}).assert_error("INVALID_INPUT")


def test_unsupported_url(invoke):
    invoke("list_tables", {}, secrets={"database_url": "mysql://x"}).assert_error("INVALID_INPUT")


def test_database_url_is_never_echoed(invoke):
    secret = "postgresql://readonly:s3cret-pass@db.invalid:5432/x"
    result = invoke("list_tables", {}, secrets={"database_url": secret})
    assert not result.ok
    assert "s3cret-pass" not in str(result.raw)


def test_needs_database_read(invoke):
    invoke("list_tables", {}, permissions=[]).assert_error("PERMISSION_DENIED")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
