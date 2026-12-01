/**
 * {{resource_name}}: read-only SQL through an HTTPS SQL gateway (for example a serverless Postgres HTTP endpoint,
 * or your own small service in front of the database). Resources cannot open raw database sockets: every call
 * goes through ctx.fetch to an allowlisted host.
 *
 * The gateway contract used here (adapt it to yours):
 *   GET https://sql.gateway.example.com/v1/query?database=<db>&sql=<sql>&params=<json array>&max_rows=<n>
 *   Authorization: Bearer <gateway_token>
 *   -> { "columns": ["id", ...], "rows": [[...], ...], "truncated": false }
 */
import { Resource, TapaworkerError, z, type Context } from "@tapaworker/resource-sdk";
import { readOnlyProblem } from "./sql.js";

const GATEWAY = "https://sql.gateway.example.com/v1/query";
const Param = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const Result = z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.unknown())), truncated: z.boolean().default(false) });

async function query(ctx: Context, sql: string, params: unknown[], maxRows: number): Promise<z.infer<typeof Result>> {
  const url = new URL(GATEWAY);
  url.searchParams.set("database", String(ctx.config.require("database")));
  url.searchParams.set("sql", sql);
  url.searchParams.set("params", JSON.stringify(params));
  url.searchParams.set("max_rows", String(maxRows));
  const res = await ctx.fetch(url, { headers: { authorization: `Bearer ${ctx.secrets.require("gateway_token")}`, accept: "application/json" } });
  const parsed = Result.safeParse(await res.json());
  if (!parsed.success) throw new TapaworkerError("UPSTREAM_ERROR", "The SQL gateway returned an unexpected response", { retryable: false });
  return parsed.data;
}

export default Resource.create({
  actions: {
    list_tables: {
      description: "Lists the tables the configured read-only user can read.",
      input: z.object({ schema: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/).default("public") }).strict(),
      output: z.object({ tables: z.array(z.object({ schema: z.string(), name: z.string() })) }),
      permissions: ["database.read", "internet.read"],
      async execute(input, ctx) {
        const r = await query(
          ctx,
          "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
          [input.schema],
          1000,
        );
        return { tables: r.rows.map((row) => ({ schema: String(row[0]), name: String(row[1]) })) };
      },
    },
    run_query: {
      description: "Runs one read-only SELECT with positional parameters and returns the rows.",
      input: z
        .object({
          sql: z.string().min(6).max(10_000),
          params: z.array(Param).max(100).default([]),
          max_rows: z.number().int().min(1).max(5000).optional(),
        })
        .strict(),
      output: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.unknown())), row_count: z.number().int(), truncated: z.boolean() }),
      permissions: ["database.read", "internet.read"],
      async execute(input, ctx) {
        const problem = readOnlyProblem(input.sql);
        if (problem) throw new TapaworkerError("INVALID_INPUT", `Rejected query: ${problem}`);
        const cap = Number(ctx.config.get("max_rows", 500)) || 500;
        const maxRows = Math.min(input.max_rows ?? cap, cap);
        const r = await query(ctx, input.sql, input.params, maxRows);
        const rows = r.rows.slice(0, maxRows);
        ctx.logger.info("query done", { rows: rows.length, columns: r.columns.length });
        return { columns: r.columns, rows, row_count: rows.length, truncated: r.truncated || r.rows.length > maxRows };
      },
    },
  },
});
