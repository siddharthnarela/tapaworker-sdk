/**
 * {{resource_name}}: an AI skill. SKILL.md tells the Worker how to behave; the actions give it tools.
 *
 * - classify_intent is pure computation (side_effects: none), so its examples are executed by `tapaworker test`.
 * - find_answer reads the workspace knowledge base through ctx.knowledge.search (needs knowledge.read). The
 *   platform implements the search; locally, tapaworker.mocks.json provides documents for `tapaworker dev`.
 */
import { Resource, z } from "@tapaworker/resource-sdk";

const INTENTS = {
  cancellation: ["cancel", "cancellation", "unsubscribe", "subscription", "terminate", "close account", "refund"],
  pricing: ["price", "pricing", "cost", "plan", "discount", "invoice", "billing"],
  support: ["error", "broken", "not working", "bug", "help", "issue", "login", "password"],
  sales: ["demo", "trial", "quote", "buy", "purchase", "sales"],
} as const;
type Intent = keyof typeof INTENTS | "other";

/** Keyword classifier: transparent and deterministic. Swap in a model call if you need more nuance. */
export function classify(message: string): { intent: Intent; confidence: number; matched: string[] } {
  const text = ` ${message.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ")} `;
  let best: { intent: Intent; matched: string[] } = { intent: "other", matched: [] };
  let total = 0;
  for (const [intent, words] of Object.entries(INTENTS) as Array<[Intent, readonly string[]]>) {
    const matched = words.filter((w) => text.includes(` ${w} `) || text.includes(` ${w}s `));
    total += matched.length;
    if (matched.length > best.matched.length) best = { intent, matched };
  }
  const confidence = total === 0 ? 0 : Math.round((best.matched.length / total) * 100) / 100;
  return { intent: best.intent, confidence, matched: best.matched };
}

export default Resource.create({
  actions: {
    classify_intent: {
      description: "Classifies a customer message as pricing, support, cancellation, sales or other.",
      input: z.object({ message: z.string().min(1).max(5000) }).strict(),
      output: z.object({
        intent: z.enum(["pricing", "support", "cancellation", "sales", "other"]),
        confidence: z.number().min(0).max(1),
        matched: z.array(z.string()),
      }),
      execute: (input) => classify(input.message),
    },
    find_answer: {
      description: "Searches the knowledge base for the approved answer to a question; answer is null when nothing relevant is found.",
      input: z
        .object({
          question: z.string().min(3).max(1000),
          limit: z.number().int().min(1).max(10).default(3),
          min_score: z.number().min(0).default(0.1),
        })
        .strict(),
      output: z.object({
        answer: z.string().nullable(),
        sources: z.array(z.object({ id: z.string(), title: z.string().nullable(), score: z.number() })),
      }),
      permissions: ["knowledge.read"],
      async execute(input, ctx) {
        const hits = (await ctx.knowledge.search(input.question, { limit: input.limit })).filter((h) => h.score >= input.min_score);
        ctx.logger.info("knowledge searched", { hits: hits.length });
        return {
          answer: hits[0]?.text ?? null,
          sources: hits.map((h) => ({ id: h.id, title: h.title ?? null, score: Math.round(h.score * 1000) / 1000 })),
        };
      },
    },
  },
});
