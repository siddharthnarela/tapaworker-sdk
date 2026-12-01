/**
 * {{resource_name}}: a knowledge processor. The platform sends documents to `process` and stores the returned
 * chunks (and facts/metadata) in the workspace knowledge base. It uses the standard input/output shape from
 * SPEC.md ("Knowledge processors"); documents whose mime_type is not in `accepts` are rejected by the SDK with
 * INVALID_INPUT before this code runs.
 */
import { Resource, TapaworkerError, z } from "@tapaworker/resource-sdk";
import { chunkText, headingsOf, htmlToMarkdownish } from "./chunker.js";

const Input = z
  .object({
    document: z
      .object({
        content: z.string().max(5_000_000),
        encoding: z.enum(["utf-8", "base64"]).default("utf-8"),
        mime_type: z.string().min(3).max(100),
        source_uri: z.string().max(2000).optional(),
        title: z.string().max(500).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    options: z
      .object({
        max_chunk_chars: z.number().int().min(200).max(8000).default(1500),
        overlap_chars: z.number().int().min(0).max(500).default(100),
      })
      .strict()
      .default({ max_chunk_chars: 1500, overlap_chars: 100 }),
  })
  .strict();

const Output = z.object({
  chunks: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      index: z.number().int(),
      start: z.number().int(),
      end: z.number().int(),
      metadata: z.object({ heading: z.string().optional() }),
    }),
  ),
  metadata: z.object({
    title: z.string().nullable(),
    mime_type: z.string(),
    characters: z.number().int(),
    words: z.number().int(),
    headings: z.array(z.string()),
    chunk_count: z.number().int(),
  }),
});

export default Resource.create({
  actions: {
    process: {
      description: "Splits one document into heading-aware chunks and returns document metadata.",
      input: Input,
      output: Output,
      execute(input, ctx) {
        const { document: doc, options } = input;
        let text = doc.content;
        if (doc.encoding === "base64") {
          if (!/^[A-Za-z0-9+/=\s]*$/.test(text)) throw new TapaworkerError("INVALID_INPUT", "content is not valid base64");
          text = Buffer.from(text, "base64").toString("utf8");
        }
        const mime = doc.mime_type.split(";")[0]!.trim().toLowerCase();
        if (mime === "text/html") text = htmlToMarkdownish(text);
        text = text.replace(/\r\n?/g, "\n");
        const chunks = chunkText(text, options.max_chunk_chars, options.overlap_chars);
        const headings = headingsOf(text);
        ctx.logger.info("document processed", { characters: text.length, chunks: chunks.length });
        return {
          chunks,
          metadata: {
            title: doc.title ?? headings[0] ?? null,
            mime_type: mime,
            characters: text.length,
            words: (text.match(/[\p{L}\p{N}]+/gu) ?? []).length,
            headings,
            chunk_count: chunks.length,
          },
        };
      },
    },
  },
});
