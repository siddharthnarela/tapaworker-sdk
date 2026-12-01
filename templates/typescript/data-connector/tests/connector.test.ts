import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

const secrets = { api_token: "rec_secret_token_abc" };
const rec = (id: string, updated_at: string) => ({ id, name: `Customer ${id}`, email: `${id}@example.com`, updated_at, attributes: { tier: "gold" } });

test("list returns a page and the next cursor", async () => {
  const fetch = createFakeFetch().get("https://api.records.example.com/v1/records*", { json: { data: [rec("r1", "2026-12-01T00:00:00Z")], next_cursor: "c2" } });
  const out = await invokeOk(resource, "list", { limit: 1 }, { fetch, secrets });
  assert.deepEqual(out, { records: [rec("r1", "2026-12-01T00:00:00Z")], next_cursor: "c2" });
  assert.equal(fetch.calls[0]!.headers.authorization, "Bearer rec_secret_token_abc");
});

test("get maps a 404 to NOT_FOUND", async () => {
  const fetch = createFakeFetch().get("https://api.records.example.com/v1/records/missing", { status: 404, json: {} });
  const res = await invoke(resource, "get", { id: "missing" }, { fetch, secrets });
  assert.equal(res.error?.code, "NOT_FOUND");
});

test("search passes the query", async () => {
  const fetch = createFakeFetch().get("https://api.records.example.com/v1/records/search*", { json: { data: [] } });
  const out = await invokeOk(resource, "search", { query: "asha" }, { fetch, secrets });
  assert.deepEqual(out, { records: [], next_cursor: null });
  assert.equal(new URL(fetch.calls[0]!.url).searchParams.get("q"), "asha");
});

test("sync follows pagination and reports the next sync point", async () => {
  const fetch = createFakeFetch()
    .on({ url: (u) => u.pathname === "/v1/records" && !u.searchParams.has("cursor"), reply: { json: { data: [rec("r1", "2026-12-01T01:00:00Z")], next_cursor: "p2" } } })
    .on({ url: (u) => u.searchParams.get("cursor") === "p2", reply: { json: { data: [rec("r2", "2026-12-01T03:00:00Z")], next_cursor: null } } });
  const out = await invokeOk<{ count: number; complete: boolean; next_since: string }>(resource, "sync", { since: "2026-12-01T00:00:00Z" }, { fetch, secrets });
  assert.equal(out.count, 2);
  assert.equal(out.complete, true);
  assert.equal(out.next_since, "2026-12-01T03:00:00Z");
});

test("sync stops at max_pages and says so", async () => {
  const fetch = createFakeFetch().get("https://api.records.example.com/v1/records*", { json: { data: [rec("r", "2026-12-01T00:00:00Z")], next_cursor: "more" } });
  const out = await invokeOk<{ complete: boolean }>(resource, "sync", { max_pages: 2 }, { fetch, secrets });
  assert.equal(out.complete, false);
  assert.equal(fetch.calls.length, 2);
});
