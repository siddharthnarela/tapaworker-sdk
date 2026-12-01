import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Context } from "@tapaworker/resource-sdk";

const pattern = /fetch\(|eval\(/g; // regex literals are not code calls

export async function convert(input: { amount: number; to: string }, ctx: Context) {
  const base = ctx.config.get("base_currency", "USD");
  const key = ctx.secrets.require("api_key");
  const res = await ctx.fetch(`https://api.frankfurter.app/latest?from=${base}&to=${input.to}`, {
    headers: { authorization: `Bearer ${key}` },
  });
  const body = (await res.json()) as { rates: Record<string, number> };
  await writeFile(join(tmpdir(), "last.json"), JSON.stringify(body));
  const mode = process.env.NODE_ENV;
  return { amount: input.amount * (body.rates[input.to] ?? 0), mode, pattern: pattern.source };
}
