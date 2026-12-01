// Run by `tapaworker test` (node:test). crm-lookup is mocked through the `resources` option.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

describe("helper actions", () => {
  it("normalises names and phone numbers", async () => {
    assert.deepEqual(await invokeOk(resource, "normalise_lead", { name: "  priya   SHARMA ", phone: "098765-43210" }),
      { name: "Priya Sharma", first_name: "Priya", phone: "+919876543210" });
    const intl = await invokeOk<{ phone: string }>(resource, "normalise_lead", { name: "Ann", phone: "0044 20 7946 0958" });
    assert.equal(intl.phone, "+442079460958");
  });

  it("rejects a phone number that is not one", async () => {
    const res = await invoke(resource, "normalise_lead", { name: "Ann", phone: "call me" });
    assert.equal(res.error?.code, "INVALID_INPUT");
  });

  it("scores buying intent", async () => {
    assert.deepEqual(await invokeOk(resource, "score_lead", { message: "Need a quote today, budget approved" }), { score: 85, tier: "hot" });
    assert.deepEqual(await invokeOk(resource, "score_lead", { message: "just looking, maybe later" }), { score: 0, tier: "cold" });
    assert.deepEqual(await invokeOk(resource, "score_lead", {}), { score: 40, tier: "warm" });
  });
});

describe("run (the workflow)", () => {
  const input = { name: "priya sharma", phone: "98765 43210", message: "Can I get a demo this week?" };

  it("greets a contact the CRM knows by their CRM name", async () => {
    const out = await invokeOk(resource, "run", input, {
      config: { company_name: "Acme Solar" },
      resources: { "crm-lookup#find_contact": { output: { found: true, first_name: "Priya", contact_id: "c_42" } } },
    });
    assert.deepEqual(out, { greeting: "Hi Priya, good to hear from you again. This is Acme Solar.", tier: "warm", known_contact: true });
  });

  it("greets a new lead when the CRM has no match", async () => {
    const out = await invokeOk(resource, "run", { ...input, message: "urgent: price for 10 units, want to buy today" }, {
      resources: { "crm-lookup#find_contact": { output: { found: false } } },
    });
    assert.deepEqual(out, { greeting: "Hi Priya, thanks for reaching out to our team. I can get you a quote right away.", tier: "hot", known_contact: false });
  });

  it("keeps going when the CRM lookup fails (on_error: continue)", async () => {
    const out = await invokeOk<{ known_contact: boolean }>(resource, "run", input, {
      resources: { "crm-lookup#find_contact": { error: { code: "UPSTREAM_ERROR", message: "CRM is down" } } },
    });
    assert.equal(out.known_contact, false);
  });

  it("fails the whole run when a local step rejects its input", async () => {
    const res = await invoke(resource, "run", { name: "Ann", phone: "nope!" }, {
      resources: { "crm-lookup#find_contact": { output: { found: false } } },
    });
    assert.equal(res.error?.code, "INVALID_INPUT");
  });
});
