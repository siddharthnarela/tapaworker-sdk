import type { Finding, SecurityReport, Severity } from "./types.js";

export interface FormatOptions {
  /** Use ANSI colours. Default: false. */
  color?: boolean;
  /** Hide findings below this severity in the human summary (the JSON report always has everything). */
  minSeverity?: Severity;
  /** Show at most this many findings per severity. Default: unlimited. */
  limit?: number;
}

const RANK: Record<Severity, number> = { block: 2, warn: 1, info: 0 };

export function formatReport(r: SecurityReport, opts: FormatOptions = {}): string {
  const c = (code: string, s: string) => (opts.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const red = (s: string) => c("31", s);
  const yellow = (s: string) => c("33", s);
  const dim = (s: string) => c("2", s);
  const bold = (s: string) => c("1", s);
  const green = (s: string) => c("32", s);
  const label: Record<Severity, string> = { block: red("BLOCK"), warn: yellow("WARN "), info: dim("INFO ") };

  const lines: string[] = [];
  const who = r.target.resourceId ? `${r.target.resourceId}@${r.target.resourceVersion ?? "?"}` : r.target.path;
  lines.push(bold(`Security check: ${who}`) + dim(` (${r.target.kind}${r.target.language ? `, ${r.target.language}` : ""}, ${r.summary.filesScanned} files)`));
  lines.push("");
  for (const ch of r.checks) {
    const mark = ch.status === "ran" ? green("ran    ") : ch.status === "skipped" ? yellow("SKIPPED") : red("ERROR  ");
    lines.push(`  ${mark} ${ch.id.padEnd(13)}${ch.note ? dim(ch.note) : ""}${ch.tool && ch.status === "ran" ? dim(` [${ch.tool}]`) : ""}`);
  }
  const min = RANK[opts.minSeverity ?? "info"];
  const shown = r.findings.filter((f) => RANK[f.severity] >= min);
  if (shown.length) lines.push("");
  const perSeverity: Record<string, number> = {};
  for (const f of shown) {
    perSeverity[f.severity] = (perSeverity[f.severity] ?? 0) + 1;
    if (opts.limit !== undefined && perSeverity[f.severity]! > opts.limit) continue;
    lines.push(...formatFinding(f, label[f.severity], dim));
  }
  for (const s of ["block", "warn", "info"] as const) {
    const n = perSeverity[s] ?? 0;
    if (opts.limit !== undefined && n > opts.limit) lines.push(dim(`  ... ${n - opts.limit} more ${s} findings (see the JSON report)`));
  }
  if (r.suppressed.length) {
    lines.push("");
    lines.push(dim(`  ${r.suppressed.length} finding(s) suppressed by the allowlist:`));
    for (const s of r.suppressed.slice(0, 20)) lines.push(dim(`    ${s.rule} ${loc(s)} - ${s.suppressedBy.reason} (${s.suppressedBy.source})`));
  }
  lines.push("");
  const counts = `${r.summary.block} block, ${r.summary.warn} warn, ${r.summary.info} info`;
  const incomplete = r.summary.complete ? "" : ` - incomplete: ${r.checks.filter((x) => x.status !== "ran" && x.note !== "skipped: not requested").map((x) => x.id).join(", ")} did not run`;
  lines.push(r.summary.passed ? green(bold(`PASSED`)) + ` (${counts})${incomplete}` : red(bold(`FAILED`)) + ` (${counts})${incomplete}`);
  return lines.join("\n");
}

function loc(f: Finding): string {
  return f.file ? `${f.file}${f.line ? `:${f.line}${f.column ? `:${f.column}` : ""}` : ""}` : "";
}

function formatFinding(f: Finding, tag: string, dim: (s: string) => string): string[] {
  const out = [`  ${tag} ${f.rule}  ${dim(loc(f))}`, `        ${f.message}`];
  if (f.snippet) out.push(dim(`        > ${f.snippet}`));
  if (f.remediation) out.push(dim(`        fix: ${f.remediation}`));
  out.push(dim(`        fingerprint: ${f.fingerprint}`));
  return out;
}
