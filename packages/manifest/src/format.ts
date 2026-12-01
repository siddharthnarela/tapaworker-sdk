/** Plain-text rendering of validation issues (the CLI adds colour on top). */
import type { ManifestIssue } from "./validate.js";

/** "file:line:col  error  message  [code]" followed by an indented hint. */
export function formatIssue(issue: ManifestIssue): string {
  const loc = `${issue.file}${issue.line !== undefined ? `:${issue.line}:${issue.column ?? 1}` : ""}`;
  const head = `${loc}  ${issue.severity}  ${issue.message}  [${issue.code}]`;
  if (!issue.hint) return head;
  return `${head}\n${issue.hint
    .split("\n")
    .map((l, i) => (i === 0 ? `    hint: ${l}` : `          ${l}`))
    .join("\n")}`;
}

/** Show the offending source line with a caret under the column. */
export function codeFrame(text: string, line: number, column: number): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (let n = Math.max(1, line - 1); n <= Math.min(lines.length, line + 1); n++) {
    const gutter = String(n).padStart(4);
    out.push(`${n === line ? ">" : " "}${gutter} | ${lines[n - 1]}`);
    if (n === line) out.push(`      | ${" ".repeat(Math.max(0, column - 1))}^`);
  }
  return out.join("\n");
}
