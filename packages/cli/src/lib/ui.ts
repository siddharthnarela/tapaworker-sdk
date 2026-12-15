/**
 * Terminal output: colours, symbols, JSON mode, step spinners, "Next" boxes and errors. Secrets never pass through here.
 *
 * Two looks, picked per run:
 *   - rich: a terminal (stdout is a TTY, not CI, not --json). Spinners with timings, boxes, a header with the version.
 *   - plain: pipes, CI and --json. No animation and no box drawing; --json keeps stdout for JSON only.
 */
import pc from "picocolors";
import { codeFrame, formatIssue, type ManifestIssue } from "@tapaworker/manifest";
import { cliVersion } from "./paths.js";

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

type Colors = ReturnType<typeof pc.createColors>;

const makeSym = (k: Colors) => ({
  ok: k.green("✓"),
  fail: k.red("✗"),
  warn: k.yellow("!"),
  info: k.cyan("●"),
  arrow: k.dim("›"),
  dot: k.dim("·"),
});

/** Colours. Reassigned by setColor() (ES module bindings are live, so importers see the change). */
export let c: Colors = pc;
export let sym = makeSym(pc);

/** Turn colours on or off for this run (--no-color and NO_COLOR are applied before any command runs). */
export function setColor(on: boolean = pc.isColorSupported): void {
  c = pc.createColors(on);
  sym = makeSym(c);
}

const isTTY = () => Boolean(process.stdout.isTTY);

/** Prompts are allowed: a terminal on both ends, not CI, not --json. */
export function interactive(opts: GlobalOptions): boolean {
  return !opts.json && isTTY() && Boolean(process.stdin.isTTY) && !process.env.CI;
}

/** The rich look: spinners, boxes, the header mark. Like interactive() but piped input is fine. */
export function rich(opts: GlobalOptions): boolean {
  return !opts.json && isTTY() && !process.env.CI && process.env.TERM !== "dumb";
}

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

/** The first line of a command's output: `◆ tapaworker 0.5.0  test  weather-tool@1.0.0`, then a blank line. */
export function header(opts: GlobalOptions, command: string, detail?: string): void {
  if (opts.json) return;
  const brand = rich(opts) ? `${c.cyan("◆")} ${c.bold("tapaworker")}` : c.bold("tapaworker");
  out(opts, `${brand} ${c.dim(cliVersion())}  ${c.bold(command)}${detail ? `  ${c.dim(detail)}` : ""}`);
  out(opts);
}

/** @deprecated use header(). */
export const heading = header;

/* ---------------- Steps: one line per stage, a spinner on the current one, a timing when each ends ---------------- */

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface Steps {
  /** Start a new step (the previous one is marked done). */
  step(message: string): void;
  /** Change the current step's text without finishing it (e.g. a state while waiting). */
  update(message: string): void;
  /** Mark the current step done, optionally with a final text. */
  done(message?: string): void;
  /** Mark the current step failed. */
  fail(message?: string): void;
  /** Finish the current step and print a warning line. */
  warn(message: string): void;
  /** Stop any spinner without printing (safe to call more than once). */
  stop(): void;
}

/**
 * Rich mode: `⠋ Bundling with esbuild  1.4 s` while running, `✓ Bundling with esbuild  412 ms` when done.
 * Plain mode: nothing, except with --verbose, where each step is one dim line on stderr (as before 0.5).
 */
export function steps(opts: GlobalOptions): Steps {
  if (!rich(opts)) {
    const log = (m: string) => {
      if (opts.verbose && !opts.json) process.stderr.write(c.dim(`  ${m}\n`));
    };
    const warn = (m: string) => {
      if (!opts.json) process.stderr.write(`${sym.warn} ${m}\n`);
    };
    return { step: log, update: () => undefined, done: () => undefined, fail: () => undefined, warn, stop: () => undefined };
  }
  const w = process.stdout;
  let current: string | undefined;
  let started = 0;
  let frame = 0;
  let timer: NodeJS.Timeout | undefined;
  const showCursor = () => w.write("\x1b[?25h");
  process.once("exit", showCursor);
  const clear = () => w.write("\r\x1b[2K");
  const draw = () => {
    if (current === undefined) return;
    const secs = (Date.now() - started) / 1000;
    clear();
    w.write(`${c.cyan(FRAMES[frame++ % FRAMES.length]!)} ${current}${secs >= 1 ? c.dim(`  ${secs.toFixed(1)} s`) : ""}`);
  };
  const end = (mark: string, message?: string) => {
    if (current === undefined) return;
    if (timer) clearInterval(timer);
    timer = undefined;
    clear();
    w.write(`${mark} ${message ?? current}  ${c.dim(duration(Date.now() - started))}\n`);
    current = undefined;
  };
  return {
    step(message) {
      end(sym.ok);
      current = message;
      started = Date.now();
      w.write("\x1b[?25l");
      draw();
      timer = setInterval(draw, 80);
      timer.unref();
    },
    update(message) {
      if (current === undefined) return this.step(message);
      current = message;
      draw();
    },
    done(message) {
      end(sym.ok, message);
      showCursor();
    },
    fail(message) {
      end(sym.fail, message);
      showCursor();
    },
    warn(message) {
      end(sym.ok);
      w.write(`${sym.warn} ${message}\n`);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (current !== undefined) clear();
      current = undefined;
      showCursor();
    },
  };
}

/** Run `fn` with a steps reporter: the current step is marked done when it returns, failed when it throws. */
export async function withSteps<T>(opts: GlobalOptions, fn: (s: Steps) => Promise<T>): Promise<T> {
  const s = steps(opts);
  try {
    const value = await fn(s);
    s.done();
    return value;
  } catch (err) {
    s.fail();
    throw err;
  } finally {
    s.stop();
  }
}

/* ---------------- Summaries and "Next" ---------------- */

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const width = (s: string) => [...strip(s)].length;

/** A blank line after the step lines (rich mode only: plain mode prints no steps, so the header's blank line is enough). */
export function gap(opts: GlobalOptions): void {
  if (rich(opts)) out(opts);
}

/** A result line: `✓ Packaged weather-tool@1.0.0  2.3 s`. */
export function result(opts: GlobalOptions, ok: boolean | "warn", message: string, detail?: string): void {
  const mark = ok === "warn" ? sym.warn : ok ? sym.ok : sym.fail;
  out(opts, `${mark} ${message}${detail ? `  ${c.dim(detail)}` : ""}`);
}

/** Aligned key/value lines under a result: `  artifact  dist/x.tgz`. Rows without a value are skipped. */
export function details(opts: GlobalOptions, rows: Array<[string, string | undefined]>): void {
  const shown = rows.filter((r): r is [string, string] => r[1] !== undefined && r[1] !== "");
  const w = Math.max(0, ...shown.map(([k]) => k.length));
  for (const [k, v] of shown) out(opts, `  ${c.dim(k.padEnd(w))}  ${v}`);
}

export type NextStep = [command: string, why?: string];

/**
 * What to run next. Rich mode draws a small box; plain mode prints "Next:" and indented lines.
 *
 *   ╭─ Next ──────────────────────────────────────────╮
 *   │  tapaworker package   test and build the upload │
 *   ╰─────────────────────────────────────────────────╯
 */
export function nextSteps(opts: GlobalOptions, items: NextStep[]): void {
  if (opts.json || !items.length) return;
  const cw = Math.max(...items.map(([cmd]) => width(cmd)));
  const lines = items.map(([cmd, why]) => `${c.bold(cmd)}${why ? `${" ".repeat(cw - width(cmd))}   ${c.dim(why)}` : ""}`);
  out(opts);
  if (!rich(opts)) {
    out(opts, "Next:");
    for (const l of lines) out(opts, `  ${l}`);
    return;
  }
  const inner = Math.max(...lines.map(width), 8) + 3;
  const title = " Next ";
  out(opts, c.dim(`╭─${title}${"─".repeat(Math.max(0, inner - title.length - 1))}╮`));
  for (const l of lines) out(opts, `${c.dim("│")}  ${l}${" ".repeat(inner - width(l) - 2)}${c.dim("│")}`);
  out(opts, c.dim(`╰${"─".repeat(inner)}╯`));
}

/* ---------------- Issues and errors ---------------- */

/** Render manifest issues with colour, a code frame and the fix hint. */
export function renderIssues(issues: ManifestIssue[], sourceText?: string, options: { frames?: boolean } = {}): string {
  return issues
    .map((i) => {
      const loc = c.cyan(`${i.file}${i.line !== undefined ? `:${i.line}:${i.column ?? 1}` : ""}`);
      const sev = i.severity === "error" ? c.red("error") : c.yellow("warning");
      const lines = [`${loc}  ${sev}  ${i.message} ${c.dim(`[${i.code}]`)}`];
      if (options.frames !== false && sourceText && i.line !== undefined && i.file.endsWith("tapaworker.resource.yaml")) {
        lines.push(c.dim(codeFrame(sourceText, i.line, i.column ?? 1)));
      }
      if (i.hint) lines.push(i.hint.split("\n").map((l, n) => `  ${n === 0 ? c.green("fix:") : "    "} ${l}`).join("\n"));
      return lines.join("\n");
    })
    .join("\n\n");
}

export { formatIssue };

const ISSUES_URL = "https://github.com/siddharthnarela/tapaworker-sdk/issues";

/**
 * An error and what to do about it:
 *
 *   ✗ Not logged in (profile default)
 *     fix: Run `tapaworker login --token` with the token TapAworker staff gave you.
 */
export function formatError(err: unknown, verbose = false): string {
  if (err instanceof CliError) {
    const hint = err.hint ? `\n  ${c.green("fix:")} ${err.hint.split("\n").join("\n       ")}` : "";
    return `${sym.fail} ${c.bold(err.message)}${hint}`;
  }
  const e = err as Error;
  const message = e?.message ?? String(err);
  if (verbose && e?.stack) return `${sym.fail} ${c.bold(message)}\n${c.dim(e.stack)}`;
  return `${sym.fail} ${c.bold(message)}\n  ${c.dim(`Run again with --verbose for details. If it looks like a bug in the CLI, please report it: ${ISSUES_URL}`)}`;
}

export function duration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function table(rows: string[][], indent = "  "): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, width(cell))));
  return rows
    .map((r) => indent + r.map((cell, i) => (i === r.length - 1 ? cell : cell + " ".repeat((widths[i] ?? 0) - width(cell)))).join("  "))
    .join("\n");
}
