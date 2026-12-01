import { test } from "node:test";
import assert from "node:assert/strict";
import { invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

type Out = { chunks: Array<{ id: string; text: string; start: number; end: number; metadata: { heading?: string } }>; metadata: { title: string | null; headings: string[]; chunk_count: number } };

const markdown = "# Refunds\n\nRefunds take 5-7 business days.\n\n## Exceptions\n\nGift cards are not refundable.";

test("splits Markdown at headings and keeps offsets", async () => {
  const out = await invokeOk<Out>(resource, "process", { document: { content: markdown, mime_type: "text/markdown" } });
  assert.deepEqual(out.metadata.headings, ["Refunds", "Exceptions"]);
  assert.equal(out.metadata.title, "Refunds");
  assert.equal(out.chunks.length, 2);
  assert.equal(out.chunks[1]!.metadata.heading, "Exceptions");
  for (const c of out.chunks) assert.equal(markdown.slice(c.start, c.end), c.text);
});

test("long sections are split with overlap below max_chunk_chars", async () => {
  const content = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
  const out = await invokeOk<Out>(resource, "process", { document: { content, mime_type: "text/plain" }, options: { max_chunk_chars: 300, overlap_chars: 50 } });
  assert.ok(out.chunks.length > 3);
  assert.ok(out.chunks.every((c) => c.text.length <= 300));
});

test("decodes base64 and strips HTML", async () => {
  const html = "<html><head><style>x{}</style></head><body><h1>Hours</h1><p>Open 9 to 6 &amp; Saturdays.</p></body></html>";
  const out = await invokeOk<Out>(resource, "process", { document: { content: Buffer.from(html).toString("base64"), encoding: "base64", mime_type: "text/html" } });
  assert.equal(out.chunks[0]!.text, "# Hours\n\nOpen 9 to 6 & Saturdays.");
});

test("rejects document types not in accepts", async () => {
  const res = await invoke(resource, "process", { document: { content: "%PDF-1.7", mime_type: "application/pdf" } });
  assert.equal(res.error?.code, "INVALID_INPUT");
});
