/**
 * {{resource_name}}: a data connector with the conventional actions list / get / search / sync over a
 * cursor-paginated REST API (a fictional one at api.records.example.com: adapt the paths and fields).
 */
import { Resource, TapaworkerError, z, type Context } from "@tapaworker/resource-sdk";

const API = "https://api.records.example.com/v1";

export const RecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  updated_at: z.string(),
  attributes: z.record(z.string(), z.unknown()),
});
const Page = z.object({ records: z.array(RecordSchema), next_cursor: z.string().nullable() });
type Page = z.infer<typeof Page>;

/** Upstream records may carry extra fields or miss optional ones; normalise them here. */
const Upstream = z.object({
  data: z.array(
    z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      name: z.string().default(""),
      email: z.string().nullable().optional(),
      updated_at: z.string(),
      attributes: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  next_cursor: z.string().nullable().optional(),
});

async function getPage(ctx: Context, path: string, params: Record<string, string | undefined>): Promise<Page> {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await ctx.fetch(url, { headers: { authorization: `Bearer ${ctx.secrets.require("api_token")}`, accept: "application/json" } });
  const parsed = Upstream.safeParse(await res.json());
  if (!parsed.success) throw new TapaworkerError("UPSTREAM_ERROR", `Unexpected response from ${path}`, { retryable: false });
  return {
    records: parsed.data.data.map((r) => ({ id: r.id, name: r.name, email: r.email ?? null, updated_at: r.updated_at, attributes: r.attributes ?? {} })),
    next_cursor: parsed.data.next_cursor ?? null,
  };
}

export default Resource.create({
  actions: {
    list: {
      description: "Lists one page of records, newest first; pass next_cursor back for the next page.",
      input: z
        .object({
          cursor: z.string().max(500).nullable().optional(),
          limit: z.number().int().min(1).max(100).default(25),
          updated_since: z.iso.datetime({ offset: true }).optional(),
        })
        .strict(),
      output: Page,
      permissions: ["internet.read"],
      execute: (input, ctx) =>
        getPage(ctx, "/records", { cursor: input.cursor ?? undefined, limit: String(input.limit), updated_since: input.updated_since }),
    },
    get: {
      description: "Returns one record by id (NOT_FOUND when it does not exist).",
      input: z.object({ id: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/) }).strict(),
      output: z.object({ record: RecordSchema }),
      permissions: ["internet.read"],
      async execute(input, ctx) {
        // 404 from the API becomes NOT_FOUND automatically (ctx.fetch raiseForStatus).
        const page = await getPage(ctx, `/records/${encodeURIComponent(input.id)}`, {});
        const record = page.records[0];
        if (!record) throw new TapaworkerError("NOT_FOUND", `No record ${input.id}`);
        return { record };
      },
    },
    search: {
      description: "Finds records whose name or email matches the query.",
      input: z.object({ query: z.string().min(2).max(200), limit: z.number().int().min(1).max(50).default(10) }).strict(),
      output: Page,
      permissions: ["internet.read"],
      execute: (input, ctx) => getPage(ctx, "/records/search", { q: input.query, limit: String(input.limit) }),
    },
    sync: {
      description: "Pulls every record updated since a time, following pagination up to max_pages.",
      input: z.object({ since: z.iso.datetime({ offset: true }).optional(), max_pages: z.number().int().min(1).max(20).default(5) }).strict(),
      output: z.object({ records: z.array(RecordSchema), count: z.number().int(), complete: z.boolean(), next_since: z.string().nullable() }),
      permissions: ["internet.read"],
      async execute(input, ctx) {
        const records: z.infer<typeof RecordSchema>[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          // Stop early rather than time out: leave a margin for the response.
          if (ctx.remainingMs() < 2000) break;
          const page: Page = await getPage(ctx, "/records", { cursor: cursor ?? undefined, limit: "100", updated_since: input.since });
          records.push(...page.records);
          cursor = page.next_cursor;
          pages++;
        } while (cursor && pages < input.max_pages);
        const newest = records.reduce<string | null>((max, r) => (max === null || r.updated_at > max ? r.updated_at : max), null);
        ctx.logger.info("sync finished", { pages, records: records.length, complete: !cursor });
        return { records, count: records.length, complete: !cursor, next_since: newest ?? input.since ?? null };
      },
    },
  },
});
