/** Heading-aware chunking for Markdown, plain text and simple HTML. Deterministic: same input, same chunks. */

export interface Chunk {
  id: string;
  text: string;
  index: number;
  start: number;
  end: number;
  metadata: { heading?: string };
}

export function htmlToMarkdownish(html: string): string {
  return html
    .replace(/<(script|style|noscript|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, text: string) => `\n${"#".repeat(Number(level))} ${text.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<(br|\/p|\/li|\/div|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

interface Section {
  heading: string | undefined;
  text: string;
  start: number;
}

/** Split into sections at Markdown headings, remembering each section's offset in the text. */
function sections(text: string): Section[] {
  const out: Section[] = [];
  const re = /^(#{1,6})\s+(.+)$/gm;
  let last = 0;
  let heading: string | undefined;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ heading, text: text.slice(last, m.index), start: last });
    heading = (m[2] as string).trim();
    last = m.index;
  }
  out.push({ heading, text: text.slice(last), start: last });
  return out.filter((s) => s.text.trim().length > 0);
}

/** Break a long section at paragraph, then sentence, then word boundaries, with overlap. */
function split(section: Section, max: number, overlap: number): Array<{ text: string; start: number }> {
  const pieces: Array<{ text: string; start: number }> = [];
  const t = section.text;
  let pos = 0;
  while (pos < t.length) {
    let end = Math.min(t.length, pos + max);
    if (end < t.length) {
      const window = t.slice(pos, end);
      const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(". "), window.lastIndexOf(" "));
      if (cut > max / 2) end = pos + cut + 1;
    }
    pieces.push({ text: t.slice(pos, end), start: section.start + pos });
    if (end >= t.length) break;
    pos = Math.max(end - overlap, pos + 1);
  }
  return pieces;
}

export function chunkText(text: string, maxChunkChars: number, overlapChars: number): Chunk[] {
  const chunks: Chunk[] = [];
  for (const s of sections(text)) {
    for (const piece of split(s, maxChunkChars, Math.min(overlapChars, Math.floor(maxChunkChars / 2)))) {
      const lead = piece.text.length - piece.text.trimStart().length;
      const body = piece.text.trim();
      if (!body) continue;
      const index = chunks.length;
      chunks.push({
        id: `chunk_${String(index).padStart(4, "0")}`,
        text: body,
        index,
        start: piece.start + lead,
        end: piece.start + lead + body.length,
        metadata: s.heading ? { heading: s.heading } : {},
      });
    }
  }
  return chunks;
}

export function headingsOf(text: string): string[] {
  return [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => (m[1] as string).trim());
}
