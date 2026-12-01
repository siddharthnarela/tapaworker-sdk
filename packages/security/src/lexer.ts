/**
 * Tiny lexers that classify every character of a source file as code, comment or string.
 * Rules run their regexes on the original text and keep only matches that start in code,
 * so `// eval(x)` or `"subprocess"` inside a docstring does not raise a finding.
 *
 * They are deliberately approximate (no full parser): good enough for security heuristics,
 * with the trade-off documented in the package README.
 */

export const CODE = 0;
export const COMMENT = 1;
export const STRING = 2;

export type Mask = Uint8Array;

const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const REGEX_KEYWORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await"]);

/** Classify a JavaScript/TypeScript source. */
export function maskJs(src: string): Mask {
  const mask = new Uint8Array(src.length);
  const n = src.length;
  let i = 0;
  // Stack of template-literal brace depths: when we are inside `${ ... }` we are in code.
  const templateStack: number[] = [];
  let braceDepth = 0;
  let lastSignificant = ""; // last non-space code token char/word for regex detection

  const fill = (from: number, to: number, kind: number) => {
    for (let k = from; k < to && k < n; k++) mask[k] = kind;
  };

  const readTemplate = (start: number): number => {
    // start points at the opening backtick or just after a closing `}` of an expression.
    let j = start;
    while (j < n) {
      const c = src[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "`") { return j + 1; }
      if (c === "$" && src[j + 1] === "{") {
        templateStack.push(braceDepth);
        braceDepth++;
        return -(j + 2); // negative: switched to code at j+2
      }
      j++;
    }
    return n;
  };

  while (i < n) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      fill(i, stop, COMMENT);
      i = stop;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      fill(i, stop, COMMENT);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") {
        if (src[j] === "\\") j++;
        j++;
      }
      fill(i, j + 1, STRING);
      i = j + 1;
      lastSignificant = "str";
      continue;
    }
    if (c === "`") {
      const r = readTemplate(i + 1);
      if (r >= 0) { fill(i, r, STRING); i = r; lastSignificant = "str"; }
      else { fill(i, -r, STRING); i = -r; lastSignificant = "("; }
      continue;
    }
    if (c === "}" && templateStack.length && templateStack[templateStack.length - 1] === braceDepth - 1) {
      templateStack.pop();
      braceDepth--;
      const r = readTemplate(i + 1);
      if (r >= 0) { fill(i, r, STRING); i = r; lastSignificant = "str"; }
      else { fill(i, -r, STRING); i = -r; lastSignificant = "("; }
      continue;
    }
    if (c === "/") {
      const isRegex = lastSignificant === "" || REGEX_PRECEDERS.has(lastSignificant) || REGEX_KEYWORDS.has(lastSignificant);
      if (isRegex) {
        let j = i + 1;
        let inClass = false;
        while (j < n && src[j] !== "\n") {
          const d = src[j];
          if (d === "\\") { j += 2; continue; }
          if (d === "[") inClass = true;
          else if (d === "]") inClass = false;
          else if (d === "/" && !inClass) break;
          j++;
        }
        while (j + 1 < n && /[a-z]/i.test(src[j + 1]!)) j++;
        fill(i, j + 1, STRING);
        i = j + 1;
        lastSignificant = "str";
        continue;
      }
    }
    if (c === "{") braceDepth++;
    else if (c === "}") braceDepth = Math.max(0, braceDepth - 1);
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j]!)) j++;
      lastSignificant = src.slice(i, j);
      i = j;
      continue;
    }
    if (!/\s/.test(c)) lastSignificant = /[0-9]/.test(c) ? "num" : c === ")" || c === "]" ? c : c;
    i++;
  }
  return mask;
}

/** Classify a Python source. */
export function maskPy(src: string): Mask {
  const mask = new Uint8Array(src.length);
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    if (c === "#") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      mask.fill(COMMENT, i, stop);
      i = stop;
      continue;
    }
    // String prefixes: r, b, u, f, rb, br, fr, rf (any case).
    let q = i;
    const pre = /^[rRbBuUfF]{0,2}/.exec(src.slice(i, i + 2))?.[0] ?? "";
    if (pre && (i === 0 || !/[\w]/.test(src[i - 1]!))) q = i + pre.length;
    const quote = src[q];
    if ((quote === '"' || quote === "'") && (q === i || pre.length > 0)) {
      const triple = src.startsWith(quote.repeat(3), q);
      const raw = /r/i.test(pre);
      let j = q + (triple ? 3 : 1);
      while (j < n) {
        if (!raw && src[j] === "\\") { j += 2; continue; }
        if (raw && src[j] === "\\" && j + 1 < n) { j += 2; continue; }
        if (triple ? src.startsWith(quote.repeat(3), j) : src[j] === quote) break;
        if (!triple && src[j] === "\n") break;
        j++;
      }
      const stop = Math.min(n, j + (triple ? 3 : 1));
      mask.fill(STRING, i, stop);
      i = stop;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /\w/.test(src[j]!)) j++;
      i = j;
      continue;
    }
    i++;
  }
  return mask;
}

/** 1-based line and column of an index. */
export function lineCol(src: string, index: number): { line: number; column: number } {
  let line = 1;
  let last = -1;
  for (let k = 0; k < index && k < src.length; k++) {
    if (src.charCodeAt(k) === 10) { line++; last = k; }
  }
  return { line, column: index - last };
}

export function lineAt(src: string, index: number): string {
  const start = src.lastIndexOf("\n", index - 1) + 1;
  const end = src.indexOf("\n", index);
  return src.slice(start, end === -1 ? src.length : end);
}
