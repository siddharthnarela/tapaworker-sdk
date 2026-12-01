import { Resource, errors, z } from "@tapaworker/resource-sdk";

const API = "https://api.frankfurter.dev/v1";
const Code = z.string().regex(/^[A-Z]{3}$/, "an ISO 4217 code such as USD");

interface LatestResponse {
  amount: number;
  base: string;
  date: string;
  rates: Record<string, number>;
}

export default Resource.create({
  id: "currency-converter",
  actions: {
    convert: {
      description: "Converts an amount from one currency to another at today's ECB reference rate.",
      permissions: ["internet.read"],
      input: z.object({ amount: z.number().positive(), from: Code.optional(), to: Code }).strict(),
      output: z.object({
        amount: z.number(),
        from: z.string(),
        to: z.string(),
        rate: z.number(),
        converted: z.number(),
        date: z.string(),
      }),
      async execute(input, ctx) {
        const from = input.from ?? String(ctx.config.get("default_base", "USD"));
        if (from === input.to) {
          return { amount: input.amount, from, to: input.to, rate: 1, converted: input.amount, date: new Date().toISOString().slice(0, 10) };
        }
        const url = `${API}/latest?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(input.to)}`;
        // ctx.fetch only reaches hosts in network.allow; raiseForStatus: false lets us explain a 404 ourselves.
        const res = await ctx.fetch(url, { raiseForStatus: false });
        if (res.status === 404) throw errors.invalidInput(`Unsupported currency: ${from} or ${input.to}`, { details: { from, to: input.to } });
        if (!res.ok) throw errors.upstream(`Frankfurter API responded with HTTP ${res.status}`, { retryable: res.status >= 500 });
        const body = (await res.json()) as LatestResponse;
        const rate = body.rates[input.to];
        if (typeof rate !== "number") throw errors.invalidInput(`Unsupported currency: ${input.to}`);
        ctx.logger.info("converted", { from, to: input.to, date: body.date });
        return {
          amount: input.amount,
          from,
          to: input.to,
          rate,
          converted: Math.round(input.amount * rate * 100) / 100,
          date: body.date,
        };
      },
    },
    list_currencies: {
      description: "Lists the supported currencies.",
      permissions: ["internet.read"],
      input: z.object({}).strict(),
      output: z.object({ currencies: z.array(z.object({ code: z.string(), name: z.string() })) }),
      async execute(_input, ctx) {
        const res = await ctx.fetch(`${API}/currencies`);
        const body = (await res.json()) as Record<string, string>;
        return { currencies: Object.entries(body).map(([code, name]) => ({ code, name })) };
      },
    },
  },
});
