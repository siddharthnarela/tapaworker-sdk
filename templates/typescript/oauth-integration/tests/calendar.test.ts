import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

// The platform injects this secret for oauth2 resources; tests pass a fake one.
const secrets = { oauth_access_token: "ya29.test-access-token" };
const window = { time_min: "2026-12-02T09:00:00+05:30", time_max: "2026-12-02T18:00:00+05:30" };

test("list_events maps Google events", async () => {
  const fetch = createFakeFetch().get("https://www.googleapis.com/calendar/v3/calendars/primary/events*", {
    json: { items: [{ id: "e1", summary: "Standup", htmlLink: "https://calendar.google.com/e1", start: { dateTime: "2026-12-02T10:00:00+05:30" }, end: { dateTime: "2026-12-02T10:15:00+05:30" } }] },
  });
  const out = await invokeOk(resource, "list_events", window, { fetch, secrets });
  assert.deepEqual(out, {
    events: [{ id: "e1", summary: "Standup", start: "2026-12-02T10:00:00+05:30", end: "2026-12-02T10:15:00+05:30", link: "https://calendar.google.com/e1" }],
  });
  assert.equal(fetch.calls[0]!.headers.authorization, "Bearer ya29.test-access-token");
});

test("create_event invites attendees", async () => {
  const fetch = createFakeFetch().post("https://www.googleapis.com/calendar/v3/calendars/sales%40acme.com/events*", {
    json: { id: "e2", status: "confirmed", htmlLink: "https://calendar.google.com/e2" },
  });
  const out = await invokeOk(
    resource,
    "create_event",
    { summary: "Demo", start: "2026-12-02T15:00:00+05:30", end: "2026-12-02T15:30:00+05:30", attendees: ["asha@example.com"], calendar_id: "sales@acme.com" },
    { fetch, secrets },
  );
  assert.deepEqual(out, { id: "e2", status: "confirmed", link: "https://calendar.google.com/e2" });
  assert.deepEqual(JSON.parse(fetch.calls[0]!.body!).attendees, [{ email: "asha@example.com" }]);
});

test("an expired token is UNAUTHORIZED; no token is CONFIG_MISSING", async () => {
  const fetch = createFakeFetch().get("https://www.googleapis.com/calendar/v3/*", { status: 401, json: {} });
  assert.equal((await invoke(resource, "list_events", window, { fetch, secrets })).error?.code, "UNAUTHORIZED");
  assert.equal((await invoke(resource, "list_events", window, { fetch })).error?.code, "CONFIG_MISSING");
});

test("end before start is rejected without a request", async () => {
  const fetch = createFakeFetch();
  const res = await invoke(resource, "create_event", { summary: "x", start: "2026-12-02T15:00:00Z", end: "2026-12-02T14:00:00Z" }, { fetch, secrets });
  assert.equal(res.error?.code, "INVALID_INPUT");
  assert.equal(fetch.calls.length, 0);
});

test("booking needs calendar.write", async () => {
  const res = await invoke(resource, "create_event", { summary: "x", start: "2026-12-02T15:00:00Z", end: "2026-12-02T16:00:00Z" }, { secrets, permissions: ["calendar.read", "internet.read"] });
  assert.equal(res.error?.code, "PERMISSION_DENIED");
});
