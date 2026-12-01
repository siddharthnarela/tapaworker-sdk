/** A small typed client for the helpdesk API. All HTTP goes through ctx.fetch. */
import { TapaworkerError, z, type Context } from "@tapaworker/resource-sdk";

export const API_BASE = "https://api.helpdesk.example.com/v1";

export const Ticket = z.object({
  id: z.string(),
  subject: z.string(),
  status: z.string(),
  priority: z.string(),
  requester_email: z.string(),
  created_at: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;

export async function helpdesk<T extends z.ZodType>(
  ctx: Context,
  path: string,
  schema: T,
  init: { method?: "GET" | "POST"; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ data: z.infer<T>; status: number }> {
  // The secret is read here and only ever sent to the allowlisted helpdesk host.
  const apiKey = ctx.secrets.require("api_key");
  const res = await ctx.fetch(`${API_BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: "application/json",
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) {
    throw new TapaworkerError("UPSTREAM_ERROR", `The helpdesk returned an unexpected response for ${path}`, { retryable: false });
  }
  return { data: parsed.data, status: res.status };
}
