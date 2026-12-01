import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { finding } from "../finding.js";
import type { CheckResult, ExecFn, ExecResult, Finding, ScanContext, Severity } from "../types.js";

export const defaultExec: ExecFn = (cmd, args, { cwd, timeoutMs }) =>
  new Promise<ExecResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(cmd, args, { cwd, shell: process.platform === "win32", env: process.env });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      if (!settled) { settled = true; resolve({ code: null, stdout, stderr: `${stderr}\ntimed out after ${timeoutMs} ms` }); }
    }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (!settled) { settled = true; resolve({ code: null, stdout, stderr: String(err.message), missing: err.code === "ENOENT" }); }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!settled) { settled = true; resolve({ code, stdout, stderr }); }
    });
  });

const NPM_SEVERITY: Record<string, Severity> = { critical: "block", high: "block", moderate: "warn", low: "info", info: "info" };

interface NpmVia { source?: number; name?: string; title?: string; url?: string; severity?: string; range?: string }
interface NpmVuln { name: string; severity: string; via: Array<NpmVia | string>; fixAvailable?: unknown; range?: string; isDirect?: boolean }

function findUp(start: string, names: string[], maxLevels = 4): string | undefined {
  let dir = start;
  for (let i = 0; i <= maxLevels; i++) {
    for (const n of names) if (existsSync(join(dir, n))) return join(dir, n);
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return undefined;
}

export function parseNpmAudit(json: string, lockLabel: string): Finding[] {
  const data = JSON.parse(json) as { vulnerabilities?: Record<string, NpmVuln>; error?: { summary?: string } };
  if (data.error) throw new Error(data.error.summary ?? "npm audit failed");
  const out: Finding[] = [];
  for (const v of Object.values(data.vulnerabilities ?? {})) {
    const advisories = v.via.filter((x): x is NpmVia => typeof x === "object");
    const through = v.via.filter((x): x is string => typeof x === "string");
    const title = advisories.map((a) => a.title).filter(Boolean).join("; ") || (through.length ? `via ${through.join(", ")}` : "known vulnerability");
    const urls = advisories.map((a) => a.url).filter(Boolean);
    const ids = urls.map((u) => /(GHSA-[\w-]+)/.exec(u!)?.[1]).filter(Boolean);
    out.push(finding({
      rule: "dependency.vulnerable",
      check: "dependencies",
      severity: NPM_SEVERITY[v.severity] ?? "warn",
      message: `${v.name}${v.range ? ` (${v.range})` : ""}: ${v.severity} - ${title}${ids.length ? ` [${ids.join(", ")}]` : ""}`,
      remediation: v.fixAvailable ? "Run `npm audit fix` or upgrade the dependency." : "No fix is published yet; replace the dependency or allowlist the advisory with a reason.",
      file: lockLabel,
      matched: `${v.name}:${ids.join(",") || title}`,
    }));
  }
  return out;
}

interface PipVuln { id: string; fix_versions?: string[]; aliases?: string[]; description?: string }
interface PipDep { name: string; version?: string; vulns?: PipVuln[]; skip_reason?: string }

export function parsePipAudit(json: string, depFile: string): Finding[] {
  const data = JSON.parse(json) as { dependencies?: PipDep[] } | PipDep[];
  const deps = Array.isArray(data) ? data : data.dependencies ?? [];
  const out: Finding[] = [];
  for (const d of deps) {
    for (const v of d.vulns ?? []) {
      const fix = v.fix_versions?.length ? v.fix_versions.join(", ") : "";
      out.push(finding({
        rule: "dependency.vulnerable",
        check: "dependencies",
        // pip-audit reports no severity: block when a fixed version exists (upgrading is the cheap, safe move).
        severity: fix ? "block" : "warn",
        message: `${d.name} ${d.version ?? ""}: ${v.id}${v.aliases?.length ? ` (${v.aliases.join(", ")})` : ""}${v.description ? ` - ${v.description.split("\n")[0]!.slice(0, 140)}` : ""}`,
        remediation: fix ? `Upgrade ${d.name} to ${fix}.` : "No fixed version yet; replace the dependency or allowlist the advisory with a reason.",
        file: depFile,
        matched: `${d.name}:${v.id}`,
      }));
    }
  }
  return out;
}

async function auditNpm(ctx: ScanContext, exec: ExecFn): Promise<{ result: CheckResult; findings: Finding[] }> {
  const id = "dependencies" as const;
  const pkg = ctx.files.find((f) => f.path === "package.json");
  let deps: Record<string, string> = {};
  if (pkg) {
    try {
      deps = (JSON.parse(pkg.content) as { dependencies?: Record<string, string> }).dependencies ?? {};
    } catch {
      return { result: { id, status: "error", note: "package.json is not valid JSON" }, findings: [] };
    }
  }
  if (!pkg && ctx.kind === "artifact") {
    return { result: { id, status: "skipped", tool: "npm audit", note: "skipped: dependencies are bundled into code/index.mjs; audit the project (package-lock.json) before packaging" }, findings: [] };
  }
  if (!pkg || Object.keys(deps).length === 0) {
    return { result: { id, status: "ran", tool: "npm audit", note: "no runtime dependencies declared in package.json" }, findings: [] };
  }

  let cwd: string;
  let lockLabel: string;
  let cleanup: (() => Promise<void>) | undefined;
  if (ctx.kind === "artifact") {
    const lock = ctx.files.find((f) => f.path === "package-lock.json" || f.path === "npm-shrinkwrap.json");
    if (!lock) {
      return { result: { id, status: "skipped", tool: "npm audit", note: "skipped: the artifact has no package-lock.json, so its dependency versions cannot be audited" }, findings: [] };
    }
    cwd = await mkdtemp(join(tmpdir(), "tapaworker-audit-"));
    cleanup = () => rm(cwd, { recursive: true, force: true });
    await writeFile(join(cwd, "package.json"), pkg.content);
    await writeFile(join(cwd, lock.path), lock.content);
    lockLabel = lock.path;
  } else {
    const lock = findUp(ctx.root, ["package-lock.json", "npm-shrinkwrap.json"]);
    if (!lock) {
      return { result: { id, status: "skipped", tool: "npm audit", note: "skipped: no package-lock.json found (run `npm install` to create one)" }, findings: [] };
    }
    cwd = dirname(lock);
    lockLabel = lock === join(ctx.root, "package-lock.json") ? "package-lock.json" : lock;
  }
  try {
    const r = await exec("npm", ["audit", "--json", "--package-lock-only", "--omit=dev"], { cwd, timeoutMs: 120_000 });
    if (r.missing) return { result: { id, status: "skipped", tool: "npm audit", note: "skipped: npm is not installed" }, findings: [] };
    if (!r.stdout.trim()) {
      return { result: { id, status: "error", tool: "npm audit", note: `npm audit produced no output (exit ${r.code}): ${r.stderr.trim().split("\n").slice(-2).join(" ")}` }, findings: [] };
    }
    try {
      const findings = parseNpmAudit(r.stdout, lockLabel);
      return { result: { id, status: "ran", tool: "npm audit", note: `audited ${lockLabel}` }, findings };
    } catch (e) {
      return { result: { id, status: "error", tool: "npm audit", note: `npm audit failed: ${(e as Error).message}` }, findings: [] };
    }
  } finally {
    await cleanup?.();
  }
}

/** The most useful line of a tool's stderr: a resolution error if there is one, else the last line. */
export function explainStderr(stderr: string): string {
  const lines = stderr.split("\n").map((l) => l.replace(/^ERROR:(\S+:)?\s*/, "").trim()).filter(Boolean);
  const key = lines.find((l) => /No matching distribution|Could not find a version|ResolutionImpossible|not found|Connection|timed out/i.test(l));
  return (key ?? lines[lines.length - 1] ?? "no error output").slice(0, 300);
}

async function auditPython(ctx: ScanContext, exec: ExecFn): Promise<{ result: CheckResult; findings: Finding[] }> {
  const id = "dependencies" as const;
  const req = ctx.files.find((f) => f.path === "requirements.txt") ?? (ctx.kind === "artifact" ? ctx.files.find((f) => f.path === "requirements.lock") : undefined);
  const pyproject = ctx.files.find((f) => f.path === "pyproject.toml");
  if (!req && !pyproject && ctx.kind === "artifact") {
    return { result: { id, status: "skipped", tool: "pip-audit", note: "skipped: the artifact has no requirements.lock (dependencies are vendored); audit the project before packaging" }, findings: [] };
  }
  if (!req && !pyproject) {
    return { result: { id, status: "ran", tool: "pip-audit", note: "no requirements.txt or pyproject.toml: no dependencies to audit" }, findings: [] };
  }
  if (req && !req.content.split("\n").some((l) => l.trim() && !l.trim().startsWith("#"))) {
    return { result: { id, status: "ran", tool: "pip-audit", note: `${req.path} lists no dependencies` }, findings: [] };
  }

  // Find pip-audit: the binary first, then the module in the current Python.
  const candidates: Array<[string, string[]]> = [["pip-audit", []], ["python3", ["-m", "pip_audit"]], ["python", ["-m", "pip_audit"]]];
  let runner: [string, string[]] | undefined;
  let version = "";
  for (const [cmd, pre] of candidates) {
    const r = await exec(cmd, [...pre, "--version"], { cwd: ctx.root, timeoutMs: 20_000 });
    if (!r.missing && r.code === 0) { runner = [cmd, pre]; version = r.stdout.trim(); break; }
  }
  if (!runner) {
    return { result: { id, status: "skipped", tool: "pip-audit", note: "skipped: pip-audit is not installed (pip install pip-audit), Python dependencies were NOT checked" }, findings: [] };
  }

  let cwd = ctx.root;
  let cleanup: (() => Promise<void>) | undefined;
  if (ctx.kind === "artifact") {
    cwd = await mkdtemp(join(tmpdir(), "tapaworker-audit-"));
    cleanup = () => rm(cwd, { recursive: true, force: true });
    if (req) await writeFile(join(cwd, req.path), req.content);
    if (pyproject) await writeFile(join(cwd, "pyproject.toml"), pyproject.content);
  }
  const target = req ? ["-r", req.path] : ["."];
  const depFile = req ? req.path : "pyproject.toml";
  try {
    const r = await exec(runner[0], [...runner[1], ...target, "--format", "json", "--progress-spinner", "off"], { cwd, timeoutMs: 300_000 });
    const jsonStart = r.stdout.search(/[[{]/);
    if (jsonStart === -1) {
      return { result: { id, status: "error", tool: version, note: `pip-audit failed (exit ${r.code}): ${explainStderr(r.stderr)}` }, findings: [] };
    }
    try {
      const findings = parsePipAudit(r.stdout.slice(jsonStart), depFile);
      return { result: { id, status: "ran", tool: version, note: `audited ${depFile}` }, findings };
    } catch (e) {
      return { result: { id, status: "error", tool: version, note: `could not read pip-audit output: ${(e as Error).message}` }, findings: [] };
    }
  } finally {
    await cleanup?.();
  }
}

export async function scanDependencies(ctx: ScanContext, exec: ExecFn = defaultExec, offline = false): Promise<{ results: CheckResult[]; findings: Finding[] }> {
  if (offline) {
    return { results: [{ id: "dependencies", status: "skipped", note: "skipped: offline mode, dependencies were NOT audited" }], findings: [] };
  }
  const langs = ctx.language ? [ctx.language] : (["typescript", "python"] as const).filter((l) =>
    l === "typescript" ? ctx.files.some((f) => f.path === "package.json") : ctx.files.some((f) => f.path === "requirements.txt" || f.path === "pyproject.toml"));
  if (langs.length === 0) {
    return { results: [{ id: "dependencies", status: "skipped", note: "skipped: could not tell the project language (no runtime.language, package.json or Python dependency file)" }], findings: [] };
  }
  const results: CheckResult[] = [];
  const findings: Finding[] = [];
  for (const l of langs) {
    const r = l === "typescript" ? await auditNpm(ctx, exec) : await auditPython(ctx, exec);
    results.push(r.result);
    findings.push(...r.findings);
  }
  return { results, findings };
}
