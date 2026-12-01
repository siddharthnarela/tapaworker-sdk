/** YAML parsing that keeps source positions, so every issue can point at a file, line and column. */
import { LineCounter, isMap, isPair, isScalar, isSeq, parseDocument, type Document, type Node, type Pair } from "yaml";

export type PathSegment = string | number;

export interface SourcePosition {
  line: number;
  column: number;
}

export interface ParsedSource {
  file: string;
  text: string;
  doc: Document.Parsed | undefined;
  value: unknown;
  /** YAML syntax errors (empty when the document parsed). */
  syntaxErrors: Array<{ message: string; line: number; column: number }>;
  /** Position of the value at `path` (or of the closest existing parent). */
  locate(path: readonly PathSegment[], target?: "key" | "value"): SourcePosition | undefined;
}

export function pointerToPath(pointer: string): PathSegment[] {
  if (pointer === "" || pointer === "/") return [];
  return pointer
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

export function pathToPointer(path: readonly PathSegment[]): string {
  return path.map((p) => "/" + String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("");
}

export function parseSource(text: string, file: string): ParsedSource {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true, version: "1.2" });
  const syntaxErrors = doc.errors.map((e) => {
    const pos = e.linePos?.[0] ?? (typeof e.pos?.[0] === "number" ? lineCounter.linePos(e.pos[0]) : { line: 1, col: 1 });
    return { message: e.message.split("\n")[0] ?? e.message, line: pos.line, column: pos.col };
  });
  const value = syntaxErrors.length === 0 ? doc.toJS({ maxAliasCount: 100 }) : undefined;

  const posOf = (offset: number | undefined): SourcePosition | undefined => {
    if (typeof offset !== "number") return undefined;
    const p = lineCounter.linePos(offset);
    return { line: p.line, column: p.col };
  };

  const locate = (path: readonly PathSegment[], target: "key" | "value" = "value"): SourcePosition | undefined => {
    if (syntaxErrors.length > 0) return undefined;
    let node: unknown = doc.contents;
    let best: SourcePosition | undefined = posOf((doc.contents as Node | null)?.range?.[0]) ?? { line: 1, column: 1 };
    for (let i = 0; i < path.length; i++) {
      const seg = path[i];
      const last = i === path.length - 1;
      if (isMap(node)) {
        const pair = node.items.find((it: Pair) => isScalar(it.key) && String(it.key.value) === String(seg));
        if (!pair) return best;
        const keyPos = posOf((pair.key as Node | null)?.range?.[0]);
        if (last && target === "key") return keyPos ?? best;
        node = pair.value;
        best = posOf((pair.value as Node | null)?.range?.[0]) ?? keyPos ?? best;
      } else if (isSeq(node) && typeof seg === "number") {
        const item = node.items[seg];
        if (item === undefined) return best;
        node = isPair(item) ? item.value : item;
        best = posOf((node as Node | null)?.range?.[0]) ?? best;
      } else {
        return best;
      }
    }
    return best;
  };

  return { file, text, doc, value, syntaxErrors, locate };
}
