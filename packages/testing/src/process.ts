/** Talk to a resource through the local runner protocol (works for both languages). */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export type RunnerLanguage = "typescript" | "python";

export interface RunnerTarget {
  projectDir: string;
  language: RunnerLanguage;
  /** TypeScript: pre-built bundle of the entry (the CLI builds one). */
  bundle?: string;
  /** Python interpreter (default: auto-detected, see findPython). */
  python?: string;
  /** Resolved manifest JSON to use instead of the YAML manifest. */
  manifestFile?: string;
  /** Extra environment for the runner process. */
  env?: NodeJS.ProcessEnv;
  /** Kill the runner after this many ms (default 120 000). */
  timeoutMs?: number;
}

/**
 * A runner reached through your own code instead of a local process: a deployed function (AWS Lambda), a
 * container, a remote sandbox. `invoke` receives the exact request text a process runner would read on stdin
 * (a `tapaworker.invoke/1` or `tapaworker.describe/1` JSON document, or deliberately malformed text for the
 * protocol fixtures) and returns what the runner wrote: the response text, or `{ stdout, stderr, exitCode }`.
 * If it throws or exceeds `timeoutMs`, the call counts as a protocol error (the conformance check fails).
 *
 * ```ts
 * const target = customRunnerTarget(async (text) => {
 *   const out = await lambda.invoke({ FunctionName, Payload: wrapEnvelope(text) });
 *   return new TextDecoder().decode(out.Payload);
 * }, { name: "lambda candidate" });
 * const results = await runInvokeConformance(target, manifest);
 * ```
 */
export interface CustomRunnerTarget {
  kind: "custom";
  invoke: (requestText: string, info: { timeoutMs: number }) => Promise<string | CustomInvokeOutput>;
  /** Shown in error messages (default "custom runner"). */
  name?: string;
  /** Fail the call after this many ms (default 120 000). */
  timeoutMs?: number;
}

export interface CustomInvokeOutput {
  stdout: string;
  stderr?: string;
  /** Default 0. A non-zero code after a response counts as a protocol error, as for process runners. */
  exitCode?: number | null;
}

/** Any target the helpers in this package can talk to. */
export type AnyRunnerTarget = RunnerTarget | CustomRunnerTarget;

export function isCustomRunnerTarget(target: AnyRunnerTarget): target is CustomRunnerTarget {
  return (target as CustomRunnerTarget).kind === "custom" && typeof (target as CustomRunnerTarget).invoke === "function";
}

/** Build a custom target from an async invoke function (see CustomRunnerTarget). */
export function customRunnerTarget(invoke: CustomRunnerTarget["invoke"], options: { name?: string; timeoutMs?: number } = {}): CustomRunnerTarget {
  return { kind: "custom", invoke, ...options };
}

export interface RunnerResult {
  /** Parsed stdout (undefined if stdout was not one JSON document). */
  response: Record<string, unknown> | undefined;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  /** Set when the runner violated the protocol (crash, no JSON, extra output). */
  protocolError?: string;
}

const require = createRequire(import.meta.url);

/** Path of the tapaworker-runner script from @tapaworker/resource-sdk. */
export function typescriptRunnerPath(): string {
  const pkg = require.resolve("@tapaworker/resource-sdk/package.json");
  return join(dirname(pkg), "dist", "runner-cli.js");
}

/**
 * Pick the Python interpreter: TAPAWORKER_PYTHON, then an activated virtualenv (VIRTUAL_ENV), then a .venv or
 * venv in the project or any parent directory (monorepos), then python3/python on PATH.
 */
export function findPython(projectDir: string): string {
  if (process.env.TAPAWORKER_PYTHON) return process.env.TAPAWORKER_PYTHON;
  const bin = (venv: string) => (process.platform === "win32" ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python"));
  if (process.env.VIRTUAL_ENV && existsSync(bin(process.env.VIRTUAL_ENV))) return bin(process.env.VIRTUAL_ENV);
  for (let dir = projectDir; ; dir = dirname(dir)) {
    for (const name of [".venv", "venv"]) if (existsSync(bin(join(dir, name)))) return bin(join(dir, name));
    if (dirname(dir) === dir) break;
  }
  return process.platform === "win32" ? "python" : "python3";
}

export function runnerCommand(target: RunnerTarget): { command: string; args: string[] } {
  if (target.language === "python") {
    // The Python runner reads the project's manifest itself (it has no --manifest option).
    const args = ["-m", "tapaworker.runner", "--project", target.projectDir];
    return { command: target.python ?? findPython(target.projectDir), args };
  }
  const args = [typescriptRunnerPath(), "--project", target.projectDir];
  if (target.bundle) args.push("--bundle", target.bundle);
  if (target.manifestFile) args.push("--manifest", target.manifestFile);
  return { command: process.execPath, args };
}

/** Parse a runner's stdout the same way for process and custom targets. */
function interpret(stdout: string, stderr: string, exitCode: number | null, durationMs: number): RunnerResult {
  let response: Record<string, unknown> | undefined;
  let protocolError: string | undefined;
  const trimmed = stdout.trim();
  try {
    response = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : undefined;
    if (!response) protocolError = `The runner wrote nothing to stdout (exit code ${exitCode})`;
  } catch {
    protocolError = `The runner's stdout is not exactly one JSON document (exit code ${exitCode})`;
  }
  if (!protocolError && exitCode !== 0) protocolError = `The runner exited with code ${exitCode} after writing a response`;
  return { response, stdout, stderr, exitCode, durationMs, ...(protocolError ? { protocolError } : {}) };
}

async function callCustom(target: CustomRunnerTarget, text: string): Promise<RunnerResult> {
  const started = Date.now();
  const timeoutMs = target.timeoutMs ?? 120_000;
  const name = target.name ?? "custom runner";
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    const raw = await Promise.race([Promise.resolve().then(() => target.invoke(text, { timeoutMs })), timeout]);
    const outp: CustomInvokeOutput = typeof raw === "string" ? { stdout: raw } : raw;
    if (!outp || typeof outp.stdout !== "string") {
      return { response: undefined, stdout: "", stderr: "", exitCode: null, durationMs: Date.now() - started, protocolError: `${name} returned neither text nor { stdout }` };
    }
    return interpret(outp.stdout, outp.stderr ?? "", outp.exitCode === undefined ? 0 : outp.exitCode, Date.now() - started);
  } catch (err) {
    return { response: undefined, stdout: "", stderr: "", exitCode: null, durationMs: Date.now() - started, protocolError: `${name} failed: ${(err as Error)?.message ?? String(err)}` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Send one request (object or raw text) to the runner and parse its single JSON response. */
export function callRunner(target: AnyRunnerTarget, request: unknown, options: { raw?: boolean } = {}): Promise<RunnerResult> {
  if (isCustomRunnerTarget(target)) return callCustom(target, options.raw ? String(request) : JSON.stringify(request));
  const { command, args } = runnerCommand(target);
  const started = Date.now();
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: target.projectDir,
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1", ...target.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, target.timeoutMs ?? 120_000);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const finish = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      if (spawnError) {
        resolvePromise({
          response: undefined,
          stdout,
          stderr,
          exitCode,
          durationMs,
          protocolError: `Could not start ${command}: ${spawnError.message}`,
        });
        return;
      }
      resolvePromise(interpret(stdout, stderr, exitCode, durationMs));
    };
    child.on("error", (err) => finish(null, err));
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {
      /* the runner may exit before reading everything */
    });
    child.stdin.end(options.raw ? String(request) : JSON.stringify(request));
  });
}
