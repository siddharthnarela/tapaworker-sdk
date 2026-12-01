/** Run a project's own tests: TypeScript via node:test on esbuild bundles, Python via pytest. */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import * as esbuild from "esbuild";
import { findPython } from "@tapaworker/testing";
import { fallbackNodePaths, manifestSpecDir } from "./paths.js";
import { WORK_DIR } from "./runtime.js";

export interface UnitTestResult {
  ran: boolean;
  passed: number;
  failed: number;
  skipped: number;
  failures: Array<{ name: string; message: string }>;
  output: string;
  /** Why the tests did not run. */
  reason?: string;
  command?: string;
}

const TEST_FILE = /\.(test|spec)\.(ts|mts|js|mjs)$/;

export function findTestFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (TEST_FILE.test(name)) out.push(full);
    }
  };
  walk(dir);
  return out;
}

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 300_000): Promise<{ code: number | null; output: string; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (output += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (output += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, output, error: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/** Read the `error:` field of a TAP YAML diagnostic block (plain or `|-` multi-line). */
function tapError(block: string[]): string {
  const i = block.findIndex((l) => /^\s*error:/.test(l));
  if (i === -1) return "";
  const line = block[i] as string;
  const indent = line.length - line.trimStart().length;
  const inline = line.trim().slice("error:".length).trim();
  if (inline && inline !== "|-" && inline !== "|" && inline !== ">-") return inline.replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
  const out: string[] = [];
  for (const l of block.slice(i + 1)) {
    if (l.trim() && l.length - l.trimStart().length <= indent) break;
    if (l.trim()) out.push(l.trim());
  }
  return out.join(" ").slice(0, 500);
}

/** Parse node's TAP output: summary counts plus the names and messages of failing tests. */
export function parseTap(output: string): Pick<UnitTestResult, "passed" | "failed" | "skipped" | "failures"> {
  const num = (key: string) => Number(new RegExp(`^# ${key} (\\d+)`, "m").exec(output)?.[1] ?? 0);
  const failures: Array<{ name: string; message: string }> = [];
  const lines = output.split(/\r?\n/);
  lines.forEach((line, i) => {
    const m = /^(\s*)not ok \d+ - (.+?)(?:\s+#.*)?$/.exec(line);
    if (!m) return;
    const name = m[2] as string;
    const block: string[] = [];
    for (const l of lines.slice(i + 1)) {
      if (/^\s*\.\.\.\s*$/.test(l)) break;
      block.push(l);
    }
    // Skip suite/file-level entries that only aggregate failing children.
    if (block.some((l) => /failureType: 'subtestsFailed'/.test(l))) return;
    if (/\.(test|spec)\.m?js$/.test(name)) return;
    failures.push({ name, message: tapError(block) });
  });
  return { passed: num("pass"), failed: num("fail"), skipped: num("skipped") + num("todo"), failures };
}

export async function runTypeScriptTests(projectDir: string, testsDir: string, filter?: string): Promise<UnitTestResult> {
  const files = findTestFiles(join(projectDir, testsDir));
  if (files.length === 0) return { ran: false, passed: 0, failed: 0, skipped: 0, failures: [], output: "", reason: `no *.test.ts files in ${testsDir}/` };
  const outdir = join(projectDir, WORK_DIR, "test-build");
  rmSync(outdir, { recursive: true, force: true });
  try {
    await esbuild.build({
      entryPoints: files,
      absWorkingDir: projectDir,
      outdir,
      outbase: projectDir,
      outExtension: { ".js": ".mjs" },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node20",
      sourcemap: "inline",
      logLevel: "silent",
      nodePaths: fallbackNodePaths(),
      banner: { js: "import { createRequire as __twCreateRequire } from 'node:module'; const require = __twCreateRequire(import.meta.url);" },
    });
  } catch (err) {
    const first = (err as esbuild.BuildFailure).errors?.[0];
    const where = first?.location ? `${first.location.file}:${first.location.line}` : "";
    return { ran: false, passed: 0, failed: 1, skipped: 0, failures: [{ name: "build tests", message: `${where} ${first?.text ?? (err as Error).message}` }], output: "", reason: "the tests did not compile" };
  }
  const bundles = files.map((f) => join(outdir, relative(projectDir, f)).replace(/\.(ts|mts|js|mjs)$/, ".mjs"));
  const args = ["--enable-source-maps", "--test", "--test-reporter=tap"];
  if (filter) args.push(`--test-name-pattern=${filter}`);
  args.push(...bundles);
  const res = await run(process.execPath, args, projectDir, { TAPAWORKER_SPEC_DIR: manifestSpecDir(), NODE_ENV: "test" });
  const parsed = parseTap(res.output);
  return { ran: true, ...parsed, output: res.output, command: `node --test ${testsDir}/` };
}

export async function runPythonTests(projectDir: string, testsDir: string, filter?: string): Promise<UnitTestResult> {
  if (!existsSync(join(projectDir, testsDir))) {
    return { ran: false, passed: 0, failed: 0, skipped: 0, failures: [], output: "", reason: `no ${testsDir}/ directory` };
  }
  const python = findPython(projectDir);
  const args = ["-m", "pytest", "-q", "-p", "no:cacheprovider", "--color=no", testsDir];
  if (filter) args.push("-k", filter);
  const res = await run(python, args, projectDir, { PYTHONDONTWRITEBYTECODE: "1" });
  if (res.error) {
    return { ran: false, passed: 0, failed: 1, skipped: 0, failures: [{ name: "pytest", message: `cannot start ${python}: ${res.error}` }], output: "", reason: "Python is not available" };
  }
  if (/No module named pytest/.test(res.output)) {
    return {
      ran: false,
      passed: 0,
      failed: 1,
      skipped: 0,
      failures: [{ name: "pytest", message: `pytest is not installed for ${python}. Run: ${python} -m pip install -e ".[dev]"` }],
      output: res.output,
      reason: "pytest is not installed",
    };
  }
  const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(res.output)?.[1] ?? 0);
  const failures = [...res.output.matchAll(/^(?:FAILED|ERROR) (\S+)(?: - (.*))?$/gm)].map((m) => ({ name: m[1] as string, message: (m[2] ?? "").trim() }));
  const failed = count("failed") + count("errors?");
  const passed = count("passed");
  if (res.code === 5 || (passed === 0 && failed === 0 && /no tests ran/.test(res.output))) {
    return { ran: false, passed: 0, failed: 0, skipped: 0, failures: [], output: res.output, reason: `no tests collected in ${testsDir}/` };
  }
  return {
    ran: true,
    passed,
    failed: failed || (res.code !== 0 && failures.length === 0 ? 1 : failed),
    skipped: count("skipped"),
    failures: failures.length || res.code === 0 ? failures : [{ name: "pytest", message: res.output.trim().split("\n").slice(-3).join(" ") }],
    output: res.output,
    command: `${python} -m pytest ${testsDir}`,
  };
}
