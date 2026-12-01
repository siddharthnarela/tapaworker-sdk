import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

const secrets = { api_key: "hd_test_secret_value_123" };
const ticket = { id: "T-1", subject: "Refund", status: "open", priority: "high", requester_email: "asha@example.com", created_at: "2026-12-01T10:00:00Z" };

test("list_tickets sends the API key and filters", async () => {
  const fetch = createFakeFetch().get("https://api.helpdesk.example.com/v1/tickets*", { json: { tickets: [ticket] } });
  const out = await invokeOk(resource, "list_tickets", { status: "open", requester_email: "asha@example.com" }, { fetch, secrets });
  assert.deepEqual(out, { tickets: [ticket], count: 1 });
  const call = fetch.calls[0]!;
  assert.equal(call.headers.authorization, `Bearer ${secrets.api_key}`);
  assert.equal(new URL(call.url).searchParams.get("status"), "open");
});

test("create_ticket posts once with an idempotency key", async () => {
  const fetch = createFakeFetch().post("https://api.helpdesk.example.com/v1/tickets", { status: 201, json: { id: "T-2", status: "open", url: "https://helpdesk.example.com/t/T-2" } });
  const res = await invoke(
    resource,
    "create_ticket",
    { subject: "Refund", description: "Charged twice for order 1042.", requester_email: "asha@example.com", idempotency_key: "call-123-refund" },
    { fetch, secrets, config: { default_priority: "high" } },
  );
  assert.equal(res.status, "ok");
  assert.deepEqual(res.output, { id: "T-2", status: "open", url: "https://helpdesk.example.com/t/T-2", created: true });
  assert.equal(fetch.calls[0]!.headers["idempotency-key"], "call-123-refund");
  assert.equal(JSON.parse(fetch.calls[0]!.body!).priority, "high");
  // The secret never appears in the response, logs included.
  assert.ok(!JSON.stringify(res).includes(secrets.api_key));
});

test("a rejected key is UNAUTHORIZED", async () => {
  const fetch = createFakeFetch().get("https://api.helpdesk.example.com/v1/tickets*", { status: 401, json: { error: "bad key" } });
  const res = await invoke(resource, "list_tickets", {}, { fetch, secrets });
  assert.equal(res.error?.code, "UNAUTHORIZED");
});

test("a missing key is CONFIG_MISSING before any request", async () => {
  const fetch = createFakeFetch();
  const res = await invoke(resource, "list_tickets", {}, { fetch });
  assert.equal(res.error?.code, "CONFIG_MISSING");
  assert.equal(fetch.calls.length, 0);
});

test("creating needs the internet.write grant", async () => {
  const res = await invoke(
    resource,
    "create_ticket",
    { subject: "Refund", description: "Charged twice for order 1042.", requester_email: "asha@example.com", idempotency_key: "call-123-refund" },
    { secrets, permissions: ["internet.read"] },
  );
  assert.equal(res.error?.code, "PERMISSION_DENIED");
});
