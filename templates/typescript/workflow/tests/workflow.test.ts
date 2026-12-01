import { test } from "node:test";
import assert from "node:assert/strict";
import { invoke, invokeOk } from "@tapaworker/testing";
import resource, { toE164 } from "../src/index.js";

test("run executes the steps with a mocked CRM lookup", async () => {
  const out = await invokeOk(resource, "run", { name: "  asha rao ", phone: "098765 43210" }, {
    resources: { "crm-lookup#find_contact": { output: { found: true, first_name: "Asha", contact_id: "c_1" } } },
  });
  assert.deepEqual(out, { greeting: "Welcome back, Asha! How can we help today?", known_contact: true });
});

test("run still greets when the CRM lookup fails (on_error: continue)", async () => {
  const out = await invokeOk(resource, "run", { name: "ravi kumar", phone: "+44 20 7946 0958" }, {
    resources: { "crm-lookup#find_contact": { error: { code: "UPSTREAM_ERROR", message: "CRM down" } } },
  });
  assert.deepEqual(out, { greeting: "Hi Ravi, thanks for reaching out! How can we help?", known_contact: false });
});

test("the default_country_code setting reaches the normalise step", async () => {
  const res = await invoke(resource, "run", { name: "Sam", phone: "(415) 555-0100" }, {
    config: { default_country_code: "+1" },
    resources: { "crm-lookup#find_contact": { output: { found: false } } },
  });
  assert.equal(res.status, "ok");
});

test("helper actions can be called directly", async () => {
  const out = await invokeOk(resource, "normalise_lead", { name: "  asha rao ", phone: "098765 43210", country_code: "+91" });
  assert.deepEqual(out, { name: "Asha Rao", first_name: "Asha", phone: "+919876543210" });
  assert.equal(toE164("0044 20 7946 0958", "+91"), "+442079460958");
});

test("invalid input stops the workflow before any step", async () => {
  const res = await invoke(resource, "run", { name: "Asha" });
  assert.equal(res.error?.code, "INVALID_INPUT");
});
