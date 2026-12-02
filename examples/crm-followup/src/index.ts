import { Resource, errors, isTapaworkerError, z, type Context } from "@tapaworker/resource-sdk";

const Email = z.string().email().max(254);

async function lookup(ctx: Context, email: string) {
  // Needs crm.read: checked locally first, then by the platform gateway.
  const [contact] = await ctx.crm.contacts.search({ email, limit: 1 });
  return contact;
}

function fullName(c: { firstname?: string | null; lastname?: string | null }): string | null {
  const name = [c.firstname, c.lastname].filter(Boolean).join(" ").trim();
  return name || null;
}

export default Resource.create({
  id: "crm-followup",
  actions: {
    find_contact: {
      description: "Looks a contact up in the workspace's CRM by email address.",
      permissions: ["crm.read"],
      input: z.object({ email: Email }),
      output: z.object({ found: z.boolean(), contact_id: z.string().nullable(), name: z.string().nullable(), company: z.string().nullable() }),
      async execute({ email }, ctx) {
        const c = await lookup(ctx, email);
        if (!c) return { found: false, contact_id: null, name: null, company: null };
        return { found: true, contact_id: c.id, name: fullName(c), company: c.company ?? null };
      },
    },

    send_follow_up: {
      description: "Emails a CRM contact a short follow-up, with a page summary when a page URL is given.",
      permissions: ["crm.read", "email.send"],
      input: z.object({ email: Email, topic: z.string().min(3).max(120), page_url: z.string().startsWith("https://").max(2000).optional() }),
      output: z.object({ contact_id: z.string(), sent: z.number().int(), captured: z.number().int(), summary_included: z.boolean() }),
      async execute({ email, topic, page_url }, ctx) {
        const contact = await lookup(ctx, email);
        if (!contact) throw errors.notFound(`The CRM has no contact with the email ${email}`);

        // A dependency call: page-summary is declared in dependencies.resources and runs with its own permissions.
        // Its output is untrusted data: only the fields we expect are used, as plain text.
        let summary: string | undefined;
        if (page_url) {
          try {
            const page = await ctx.resources.invoke<{ title?: unknown; summary?: unknown }>("page-summary", "summarize_page", { url: page_url, max_sentences: 3 });
            if (typeof page.summary === "string" && page.summary) summary = `${typeof page.title === "string" ? `${page.title}: ` : ""}${page.summary}`.slice(0, 1500);
          } catch (err) {
            // The follow-up still goes out without the summary; anything but a dependency failure is re-thrown.
            if (!isTapaworkerError(err) || err.code === "PERMISSION_DENIED") throw err;
            ctx.logger.warn("page summary unavailable", { code: err.code });
          }
        }

        const hello = contact.firstname ? `Hi ${contact.firstname},` : "Hello,";
        const signOff = String(ctx.config.get("sign_off", "The team"));
        const text = [hello, "", `Thanks for your time today. Following up on: ${topic}.`, ...(summary ? ["", summary] : []), "", signOff].join("\n");
        // Needs email.send. Over the per-call limit the gateway answers PERMISSION_DENIED with
        // details.reason "approval_required"; in safe mode (approved, not yet published) it is captured, not sent.
        const result = await ctx.email.send({ to: [email], subject: `Following up: ${topic}`, text });
        ctx.logger.info("follow-up emailed", { contact_id: contact.id, sent: result.sent, captured: result.captured });
        return { contact_id: contact.id, sent: result.sent, captured: result.captured, summary_included: summary !== undefined };
      },
    },
  },
});
