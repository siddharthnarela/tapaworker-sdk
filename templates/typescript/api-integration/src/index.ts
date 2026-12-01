/**
 * {{resource_name}}: an integration with a REST API that uses an API key.
 *
 * - The key is a required secret (configuration.required, secret: true). The platform stores it encrypted and
 *   passes it in `secrets`; locally it comes from .env. The SDK redacts it from logs, errors and output.
 * - Reads use internet.read; the write uses internet.write and declares side_effects: external.
 * - HTTP errors map to TapAworker codes automatically: 401/403 UNAUTHORIZED, 404 NOT_FOUND, 429 RATE_LIMITED,
 *   5xx UPSTREAM_ERROR.
 */
import { Resource, z } from "@tapaworker/resource-sdk";
import { Ticket, helpdesk } from "./client.js";

const Priority = z.enum(["low", "normal", "high"]);

export default Resource.create({
  actions: {
    list_tickets: {
      description: "Lists recent support tickets, optionally filtered by status or requester email.",
      input: z
        .object({
          status: z.enum(["open", "pending", "closed"]).optional(),
          requester_email: z.email().optional(),
          limit: z.number().int().min(1).max(100).default(20),
        })
        .strict(),
      output: z.object({ tickets: z.array(Ticket), count: z.number().int() }),
      permissions: ["internet.read"],
      async execute(input, ctx) {
        const query = new URLSearchParams({ limit: String(input.limit) });
        if (input.status) query.set("status", input.status);
        if (input.requester_email) query.set("requester_email", input.requester_email);
        const { data } = await helpdesk(ctx, `/tickets?${query}`, z.object({ tickets: z.array(Ticket) }));
        return { tickets: data.tickets, count: data.tickets.length };
      },
    },
    create_ticket: {
      description: "Opens a new support ticket on behalf of a customer (idempotent with idempotency_key).",
      input: z
        .object({
          subject: z.string().min(3).max(200),
          description: z.string().min(10).max(5000),
          requester_email: z.email(),
          priority: Priority.optional(),
          idempotency_key: z.string().min(8).max(100),
        })
        .strict(),
      output: z.object({ id: z.string(), status: z.string(), url: z.string(), created: z.boolean() }),
      permissions: ["internet.write"],
      async execute(input, ctx) {
        const priority = input.priority ?? Priority.catch("normal").parse(ctx.config.get("default_priority"));
        const { data, status } = await helpdesk(ctx, "/tickets", z.object({ id: z.string(), status: z.string(), url: z.string() }), {
          method: "POST",
          headers: { "idempotency-key": input.idempotency_key },
          body: { subject: input.subject, description: input.description, requester_email: input.requester_email, priority },
        });
        ctx.logger.info("ticket created", { id: data.id, replay: status === 200 });
        // 201 = created; 200 = the idempotency key matched an existing ticket.
        return { ...data, created: status === 201 };
      },
    },
  },
});
