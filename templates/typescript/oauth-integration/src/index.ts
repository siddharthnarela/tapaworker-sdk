/**
 * {{resource_name}}: an OAuth 2.0 integration (Google Calendar).
 *
 * auth.type oauth2 means the platform runs the OAuth consent flow when a workspace installs the resource,
 * refreshes tokens, and injects the current access token as the secret `oauth_access_token`. The resource never
 * sees a refresh token or a password, and must not declare oauth_access_token in configuration.
 * For local runs, put a short-lived token in .env (see README).
 */
import { Resource, TapaworkerError, z, type Context } from "@tapaworker/resource-sdk";

const API = "https://www.googleapis.com/calendar/v3";

const GoogleEvent = z.object({
  id: z.string(),
  summary: z.string().optional(),
  htmlLink: z.string().optional(),
  status: z.string().optional(),
  start: z.object({ dateTime: z.string().optional(), date: z.string().optional() }).optional(),
  end: z.object({ dateTime: z.string().optional(), date: z.string().optional() }).optional(),
});
const Event = z.object({ id: z.string(), summary: z.string(), start: z.string(), end: z.string(), link: z.string() });

async function google<T extends z.ZodType>(ctx: Context, path: string, schema: T, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<z.infer<T>> {
  const token = ctx.secrets.require("oauth_access_token");
  const res = await ctx.fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) throw new TapaworkerError("UPSTREAM_ERROR", "Google Calendar returned an unexpected response", { retryable: false });
  return parsed.data;
}

const calendarPath = (ctx: Context, id: string | undefined) =>
  `/calendars/${encodeURIComponent(id ?? String(ctx.config.get("calendar_id", "primary")))}/events`;

export default Resource.create({
  actions: {
    list_events: {
      description: "Lists events between two times, in start order.",
      input: z
        .object({
          time_min: z.iso.datetime({ offset: true }),
          time_max: z.iso.datetime({ offset: true }),
          calendar_id: z.string().min(1).max(200).optional(),
          max_results: z.number().int().min(1).max(50).default(10),
        })
        .strict(),
      output: z.object({ events: z.array(Event) }),
      permissions: ["calendar.read", "internet.read"],
      async execute(input, ctx) {
        if (Date.parse(input.time_max) <= Date.parse(input.time_min)) {
          throw new TapaworkerError("INVALID_INPUT", "time_max must be after time_min");
        }
        const q = new URLSearchParams({
          timeMin: input.time_min,
          timeMax: input.time_max,
          singleEvents: "true",
          orderBy: "startTime",
          maxResults: String(input.max_results),
        });
        const data = await google(ctx, `${calendarPath(ctx, input.calendar_id)}?${q}`, z.object({ items: z.array(GoogleEvent).default([]) }));
        return {
          events: data.items.map((e) => ({
            id: e.id,
            summary: e.summary ?? "(no title)",
            start: e.start?.dateTime ?? e.start?.date ?? "",
            end: e.end?.dateTime ?? e.end?.date ?? "",
            link: e.htmlLink ?? "",
          })),
        };
      },
    },
    create_event: {
      description: "Books a meeting at a confirmed time and invites the attendees.",
      input: z
        .object({
          summary: z.string().min(1).max(200),
          start: z.iso.datetime({ offset: true }),
          end: z.iso.datetime({ offset: true }),
          attendees: z.array(z.email()).max(50).default([]),
          description: z.string().max(5000).optional(),
          calendar_id: z.string().min(1).max(200).optional(),
        })
        .strict(),
      output: z.object({ id: z.string(), status: z.string(), link: z.string() }),
      permissions: ["calendar.write", "internet.write"],
      async execute(input, ctx) {
        if (Date.parse(input.end) <= Date.parse(input.start)) throw new TapaworkerError("INVALID_INPUT", "end must be after start");
        const event = await google(ctx, `${calendarPath(ctx, input.calendar_id)}?sendUpdates=all`, GoogleEvent, {
          method: "POST",
          body: {
            summary: input.summary,
            description: input.description,
            start: { dateTime: input.start },
            end: { dateTime: input.end },
            attendees: input.attendees.map((email) => ({ email })),
          },
        });
        ctx.logger.info("event created", { id: event.id, attendees: input.attendees.length });
        return { id: event.id, status: event.status ?? "confirmed", link: event.htmlLink ?? "" };
      },
    },
  },
});
