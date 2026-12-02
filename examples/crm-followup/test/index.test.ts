// Run by `tapaworker test` (node:test). The CRM, the mail sender and page-summary are fakes: nothing leaves the machine.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakePlatform, invokeError, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

const contacts = [{ id: "c_42", email: "asha@example.com", firstname: "Asha", lastname: "Rao", company: "Sunrise Homes" }];

describe("find_contact", () => {
  it("finds a known contact and reports an unknown one", async () => {
    const platform = createFakePlatform({ contacts });
    assert.deepEqual(await invokeOk(resource, "find_contact", { email: "asha@example.com" }, { platform }), {
      found: true,
      contact_id: "c_42",
      name: "Asha Rao",
      company: "Sunrise Homes",
    });
    assert.deepEqual(await invokeOk(resource, "find_contact", { email: "nobody@example.com" }, { platform }), { found: false, contact_id: null, name: null, company: null });
  });
});

describe("send_follow_up", () => {
  const input = { email: "asha@example.com", topic: "Rooftop solar quote", page_url: "https://en.wikipedia.org/wiki/Rooftop_solar_power" };

  it("emails the contact with the page summary from page-summary", async () => {
    const platform = createFakePlatform({ contacts });
    platform.resources.register("page-summary", "summarize_page", { url: input.page_url, title: "Rooftop solar power", description: null, summary: "Panels on roofs make power.", word_count: 900 });
    const out = await invokeOk(resource, "send_follow_up", input, { platform, config: { sign_off: "Team Sunrise" } });
    assert.deepEqual(out, { contact_id: "c_42", sent: 1, captured: 0, summary_included: true });
    const [mail] = platform.email.sent;
    assert.equal(mail?.to, "asha@example.com");
    assert.equal(mail?.subject, "Following up: Rooftop solar quote");
    assert.match(mail?.text ?? "", /^Hi Asha,[\s\S]*Rooftop solar power: Panels on roofs make power\.[\s\S]*Team Sunrise$/);
    // The dependency was called with the range declared in dependencies.resources.
    assert.deepEqual(platform.resources.calls.map((c) => c.body), [{ ref: "page-summary@^1.0.0", action: "summarize_page", input: { url: input.page_url, max_sentences: 3 } }]);
  });

  it("still follows up when page-summary fails", async () => {
    const platform = createFakePlatform({ contacts });
    platform.resources.register("page-summary", "summarize_page", { error: { code: "UPSTREAM_ERROR", message: "site down" } });
    assert.deepEqual(await invokeOk(resource, "send_follow_up", input, { platform }), { contact_id: "c_42", sent: 1, captured: 0, summary_included: false });
  });

  it("in safe mode the email is captured, not sent", async () => {
    const platform = createFakePlatform({ contacts, safeMode: true });
    const out = await invokeOk(resource, "send_follow_up", { email: "asha@example.com", topic: "Quote" }, { platform });
    assert.deepEqual(out, { contact_id: "c_42", sent: 0, captured: 1, summary_included: false });
    assert.equal(platform.email.captured.length, 1);
  });

  it("an unknown contact is NOT_FOUND and nothing is sent", async () => {
    const platform = createFakePlatform({ contacts });
    const err = await invokeError(resource, "send_follow_up", { email: "nobody@example.com", topic: "Quote" }, { platform });
    assert.equal(err.code, "NOT_FOUND");
    assert.equal(platform.email.outbox.length, 0);
  });

  it("without email.send granted it is refused before the code runs", async () => {
    const platform = createFakePlatform({ contacts });
    const err = await invokeError(resource, "send_follow_up", { email: "asha@example.com", topic: "Quote" }, { platform, permissions: ["crm.read"] });
    assert.equal(err.code, "PERMISSION_DENIED");
    assert.equal(platform.crm.calls.length, 0);
  });

  it("a workspace without a CRM gets CONFIG_MISSING", async () => {
    const platform = createFakePlatform({ contacts, connected: { crm: false } });
    const err = await invokeError(resource, "find_contact", { email: "asha@example.com" }, { platform });
    assert.equal(err.code, "CONFIG_MISSING");
  });
});
