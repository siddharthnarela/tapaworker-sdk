/** Terminal output: colours, symbols, JSON mode and errors. Secrets never pass through here. */
import pc from "picocolors";
import { codeFrame, formatIssue, type ManifestIssue } from "@tapaworker/manifest";

export const EXIT = {
  OK: 0,
  /** Validation, test or build failure. */
  FAILURE: 1,
  /** Not available (deploy, deployment-status, rollback: TapAworker deploys). */
  UNAVAILABLE: 2,
  /** Bad usage (unknown option, missing argument). */
  USAGE: 64,
} as const;

export class CliError extends Error {
  readonly hint: string | undefined;
  readonly exitCode: number;
  readonly code: string;
  constructor(message: string, options: { hint?: string; exitCode?: number; code?: string } = {}) {
    super(message);
    this.name = "CliError";
    this.hint = options.hint;
    this.exitCode = options.exitCode ?? EXIT.FAILURE;
    this.code = options.code ?? "error";
  }
}

export interface GlobalOptions {
  json?: boolean;
  color?: boolean;
  verbose?: boolean;
  project?: string;
}

const isTTY = () => Boolean(process.stdout.isTTY);

export const c = pc;

export const sym = {
  ok: pc.green("✓"),
  fail: pc.red("✗"),
  warn: pc.yellow("!"),
  info: pc.cyan("●"),
  arrow: pc.dim("›"),
  dot: pc.dim("·"),
};

/** Print a line to stdout (suppressed in --json mode, where stdout carries JSON only). */
export function out(opts: GlobalOptions, line = ""): void {
  if (!opts.json) process.stdout.write(line + "\n");
}

/** Status lines go to stderr in JSON mode so stdout stays machine-readable. */
export function note(opts: GlobalOptions, line: string): void {
  (opts.json ? process.stderr : process.stdout).write(line + "\n");
}

export function printJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

export function heading(opts: GlobalOptions, title: string, subtitle?: string): void {
  out(opts, `${pc.bold(pc.cyan("tapaworker"))} ${pc.bold(title)}${subtitle ? pc.dim(`  ${subtitle}`) : ""}`);
}

export function interactive(opts: GlobalOptions): boolean {
  return !opts.json && isTTY() && Boolean(process.stdin.isTTY) && !process.env.CI;
}

/** Render manifest issues with colour, a code frame and the fix hint. */
export function renderIssues(issues: ManifestIssue[], sourceText?: string, options: { frames?: boolean } = {}): string {
  return issues
    .map((i) => {
      const loc = pc.cyan(`${i.file}${i.line !== undefined ? `:${i.line}:${i.column ?? 1}` : ""}`);
      const sev = i.severity === "error" ? pc.red("error") : pc.yellow("warning");
      const lines = [`${loc}  ${sev}  ${i.message} ${pc.dim(`[${i.code}]`)}`];
      if (options.frames !== false && sourceText && i.line !== undefined && i.file.endsWith("tapaworker.resource.yaml")) {
        lines.push(pc.dim(codeFrame(sourceText, i.line, i.column ?? 1)));
      }
      if (i.hint) lines.push(i.hint.split("\n").map((l, n) => `  ${n === 0 ? pc.green("fix:") : "    "} ${l}`).join("\n"));
      return lines.join("\n");
    })
    .join("\n\n");
}

export { formatIssue };

export function formatError(err: unknown, verbose = false): string {
  if (err instanceof CliError) {
    return `${pc.red("error")} ${err.message}${err.hint ? `\n  ${pc.green("fix:")} ${err.hint}` : ""}`;
  }
  const e = err as Error;
  return `${pc.red("error")} ${e?.message ?? String(err)}${verbose && e?.stack ? `\n${pc.dim(e.stack)}` : ""}`;
}

export function duration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function table(rows: string[][], indent = "  "): string {
  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const widths: number[] = [];
  for (const r of rows) r.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, strip(cell).length)));
  return rows
    .map((r) => indent + r.map((cell, i) => (i === r.length - 1 ? cell : cell + " ".repeat((widths[i] ?? 0) - strip(cell).length))).join("  "))
    .join("\n");
}
