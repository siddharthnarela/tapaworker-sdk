/**
 * {{resource_name}}: a pure-computation tool. No network, no permissions: the simplest kind of resource.
 *
 * The manifest (tapaworker.resource.yaml + schemas/) is what Workers and reviewers see; the zod schemas below
 * give you typed input/output and are checked against it by `tapaworker test`.
 */
import { Resource, z } from "@tapaworker/resource-sdk";

const AnalyzeInput = z
  .object({
    text: z.string().min(1).max(100_000).describe("The text to analyse."),
    top: z.number().int().min(1).max(20).default(5).describe("How many of the most frequent words to return."),
  })
  .strict();

const AnalyzeOutput = z.object({
  words: z.number().int().min(0),
  sentences: z.number().int().min(0),
  characters: z.number().int().min(0),
  reading_time_seconds: z.number().min(0),
  top_words: z.array(z.object({ word: z.string(), count: z.number().int().min(1) })),
});

const WORDS_PER_MINUTE = 200;

/** Plain function, exported so it can be unit-tested without the SDK. */
export function analyzeText(text: string, top: number): z.infer<typeof AnalyzeOutput> {
  const words = text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 0).length;
  // Count in first-seen order; a stable sort keeps ties in that order.
  const counts = new Map<string, number>();
  for (const w of words) {
    const key = w.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const top_words = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([word, count]) => ({ word, count }));
  return {
    words: words.length,
    sentences,
    characters: text.length,
    reading_time_seconds: Math.round((words.length / WORDS_PER_MINUTE) * 60 * 10) / 10,
    top_words,
  };
}

export default Resource.create({
  actions: {
    analyze_text: {
      description: "Counts words, sentences and characters, estimates reading time and lists the most frequent words.",
      input: AnalyzeInput,
      output: AnalyzeOutput,
      execute(input, ctx) {
        ctx.logger.debug("analysing text", { characters: input.text.length });
        return analyzeText(input.text, input.top);
      },
    },
  },
});
