import sqlite3

import pytest


@pytest.fixture
def database(tmp_path):
    path = tmp_path / "shop.db"
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total NUMERIC, placed_at TEXT);
        CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100;
        INSERT INTO customers VALUES (42, 'Asha'), (43, 'Ravi');
        INSERT INTO orders VALUES (1, 42, 99.5, '2026-11-01'), (2, 42, 250, '2026-11-15'), (3, 43, 10, '2026-11-20');
        """
    )
    conn.commit()
    conn.close()
    return path


@pytest.fixture
def tapaworker_secrets(database):
    return {"database_url": f"sqlite:///{database}"}
