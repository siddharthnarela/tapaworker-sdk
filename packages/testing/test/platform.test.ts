import { describe, expect, it } from "vitest";
import { Resource, z } from "@tapaworker/resource-sdk";
import { createFakePlatform, invoke, invokeError, invokeOk, startFakeGateway } from "../src/index.js";

const followUp = Resource.create({
  actions: {
    follow_up: {
      description: "Looks a lead up in the CRM, emails them and notes it.",
      permissions: ["crm.write", "email.send"],
      input: z.object({ email: z.string() }),
      output: z.object({ contact_id: z.string(), sent: z.number() }),
      execute: async ({ email }, ctx) => {
        const [contact] = await ctx.crm.contacts.search({ email });
        if (!contact) throw new Error("no contact");
        const mail = await ctx.email.send({ to: [email], subject: "Following up", text: `Hi ${contact.firstname ?? ""}` });
        await ctx.crm.notes.create({ contact_id: contact.id, body: "Follow-up sent" });
        return { contact_id: contact.id, sent: mail.sent };
      },
    },
  },
});
const manifest = {
  id: "follow-up",
  version: "1.0.0",
  permissions: ["crm.write", "email.send"],
  actions: [{ id: "follow_up", permissions: ["crm.write", "email.send"], input_schema: { type: "object" }, output_schema: { type: "object" } }],
};

describe("platform fakes", () => {
  it("FakeCRM, FakeEmail and the note show what the action did", async () => {
    const fake = createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com", firstname: "Asha" }] });
    const out = await invokeOk(followUp, "follow_up", { email: "asha@example.com" }, { manifest, platform: fake });
    expect(out).toEqual({ contact_id: "c_1", sent: 1 });
    expect(fake.email.sent.map((e) => [e.to, e.subject])).toEqual([["asha@example.com", "Following up"]]);
    expect(fake.crm.notes).toEqual([{ note_id: expect.any(String), contact_id: "c_1", body: "Follow-up sent" }]);
    expect(fake.crm.calls.map((c) => c.op)).toEqual(["crm/contacts/search", "crm/notes"]);
  });

  it("safe mode captures external email; a missing permission is refused locally", async () => {
    const fake = createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com" }], safeMode: true });
    expect(await invokeOk(followUp, "follow_up", { email: "asha@example.com" }, { manifest, platform: fake })).toEqual({ contact_id: "c_1", sent: 0 });
    expect(fake.email.captured).toHaveLength(1);
    const err = await invokeError(followUp, "follow_up", { email: "asha@example.com" }, { manifest, platform: fake, permissions: ["crm.write"] });
    expect(err).toMatchObject({ code: "PERMISSION_DENIED", details: { reason: "permission_not_granted" } });
  });

  it("the same fakes work behind the fake gateway (a real socket, like the platform)", async () => {
    const fake = createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com", firstname: "Asha" }] });
    const gw = await startFakeGateway({ platform: fake });
    try {
      const res = await invoke(followUp, "follow_up", { email: "asha@example.com" }, { manifest, services: gw.services() });
      expect(res.status).toBe("ok");
      expect(gw.requests.map((r) => r.op)).toEqual(["crm/contacts/search", "email/send", "crm/notes"]);
      expect(fake.email.sent).toHaveLength(1);
      const bad = await fetch(`${gw.proxyUrl}/v1/email/send`, { method: "POST", body: "{}" });
      expect(bad.status).toBe(403); // origin-form is refused, like the egress proxy
    } finally {
      await gw.close();
    }
  });
});
