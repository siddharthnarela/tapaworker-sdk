import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";
import { readOnlyProblem } from "../src/sql.js";

const secrets = { gateway_token: "test-token" };
const config = { database: "shop", max_rows: 2 };

test("run_query sends parameters separately from the SQL", async () => {
  const fetch = createFakeFetch().get("https://sql.gateway.example.com/v1/query*", {
    json: { columns: ["id", "total"], rows: [["o1", 10], ["o2", 20], ["o3", 30]] },
  });
  const out = await invokeOk(resource, "run_query", { sql: "SELECT id, total FROM orders WHERE email = $1", params: ["a@example.com"] }, { fetch, secrets, config });
  assert.deepEqual(out, { columns: ["id", "total"], rows: [["o1", 10], ["o2", 20]], row_count: 2, truncated: true });
  const url = new URL(fetch.calls[0]!.url);
  assert.equal(url.searchParams.get("params"), '["a@example.com"]');
  assert.equal(url.searchParams.get("database"), "shop");
});

test("writes and stacked statements are rejected before any request", async () => {
  const fetch = createFakeFetch();
  for (const sql of ["DELETE FROM orders", "SELECT 1; DROP TABLE orders", "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x", "SELECT * INTO copy FROM orders"]) {
    const res = await invoke(resource, "run_query", { sql }, { fetch, secrets, config });
    assert.equal(res.error?.code, "INVALID_INPUT", sql);
  }
  assert.equal(fetch.calls.length, 0);
});

test("keywords inside string literals are fine", () => {
  assert.equal(readOnlyProblem("SELECT * FROM notes WHERE body = 'please delete me; now'"), undefined);
  assert.equal(readOnlyProblem("select 1;"), undefined);
});

test("list_tables reads information_schema", async () => {
  const fetch = createFakeFetch().get("https://sql.gateway.example.com/v1/query*", { json: { columns: ["table_schema", "table_name"], rows: [["public", "orders"]] } });
  const out = await invokeOk(resource, "list_tables", {}, { fetch, secrets, config });
  assert.deepEqual(out, { tables: [{ schema: "public", name: "orders" }] });
});

test("missing database setting is CONFIG_MISSING", async () => {
  const res = await invoke(resource, "list_tables", {}, { secrets });
  assert.equal(res.error?.code, "CONFIG_MISSING");
});
