/**
 * The standard test suite behind `tapaworker test` and `tapaworker package`: manifest validation, handler
 * registration, input/output/permission checks through the runner protocol, conformance fixtures, security
 * checks and the project's own tests. Produces the tapaworker.test-report/1 report.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAgainst, type ResolvedManifest } from "@tapaworker/manifest";
import {
  ReportBuilder,
  callRunner,
  findPython,
  loadLocalSettings,
  runInvokeConformance,
  type RunnerTarget,
  type SectionName,
  type TestReport,
} from "@tapaworker/testing";
import { openProject } from "./project.js";
import { prepareTarget } from "./runtime.js";
import { runSecurityChecks } from "./security.js";
import { runPythonTests, runTypeScriptTests, type UnitTestResult } from "./unit-tests.js";
import { CliError } from "./ui.js";

export interface SuiteOptions {
  project?: string;
  /** Limit per-action checks and unit tests to one action. */
  action?: string;
  /** Skip dependency audits that need the network. */
  offline?: boolean;
  /** Skip the language's own tests. */
  skipUnit?: boolean;
  /** Progress callback for the spinner. */
  onProgress?: (message: string) => void;
  /** Fixed timestamp for reproducible reports (SOURCE_DATE_EPOCH). */
  generatedAt?: string;
}

export interface SuiteResult {
  report: TestReport;
  projectDir: string;
  unit?: UnitTestResult;
  manifest?: ResolvedManifest;
  /** The describe/1 response (resolved manifest from the runner). */
  described?: Record<string, unknown>;
  target?: RunnerTarget;
}

const FIXTURE_SECTION: Record<string, SectionName> = {
  describe: "Action Registration",
  "unknown-action": "Action Registration",
  "unknown-resource": "Action Registration",
  "input-not-object": "Input Validation",
  "malformed-json": "Input Validation",
  "missing-context": "Input Validation",
  "wrong-protocol": "Input Validation",
  "permission-not-granted": "Permission Validation",
};

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  return v;
}

function baseRequest(m: ResolvedManifest, action: string, input: unknown, extra: { permissions?: string[]; config?: Record<string, unknown>; secrets?: Record<string, string> } = {}) {
  return {
    protocol: "tapaworker.invoke/1",
    invocation_id: `inv_test_${randomUUID().slice(0, 8)}`,
    resource: { id: m.id, version: m.version },
    action,
    input,
    context: {
      workspace_id: "ws_test",
      department_id: null,
      worker_id: "wkr_test",
      permissions: extra.permissions ?? [...m.permissions],
      locale: "en-IN",
      timezone: "Asia/Kolkata",
      deadline_ms: Date.now() + 60_000,
      trace_id: `tr_test_${randomUUID().slice(0, 8)}`,
      env: "local",
    },
    config: extra.config ?? {},
    secrets: extra.secrets ?? {},
  };
}

/** Placeholder values for required configuration, for checks that must get past CONFIG_MISSING. */
function placeholderConfig(m: ResolvedManifest) {
  const config: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  for (const e of m.configuration.required) {
    if (e.secret) secrets[e.key] = "conformance-value";
    else config[e.key] = "conformance-value";
  }
  return { config, secrets };
}

/**
 * Python projects: the report comes from S1's harness (`python -m tapaworker_testing report --run-tests --json`),
 * so Python and the CLI agree check for check. The CLI adds the @tapaworker/security scan to Security Checks.
 */
async function runPythonSuite(projectDir: string, options: SuiteOptions): Promise<SuiteResult> {
  const progress = options.onProgress ?? (() => undefined);
  const python = findPython(projectDir);
  const tmp = mkdtempSync(join(tmpdir(), "tapaworker-report-"));
  const out = join(tmp, "report.json");
  progress("Running the Python test harness (tapaworker_testing)");
  const args = ["-m", "tapaworker_testing", "report", "--project", projectDir, "--json", out];
  if (!options.skipUnit) args.splice(3, 0, "--run-tests");
  const run = await new Promise<{ code: number | null; output: string; error?: string }>((resolve) => {
    const child = spawn(python, args, { cwd: projectDir, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (output += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (output += d));
    child.on("error", (err) => resolve({ code: null, output, error: err.message }));
    child.on("close", (code) => resolve({ code, output }));
  });
  let pyReport: TestReport | undefined;
  try {
    pyReport = JSON.parse(readFileSync(out, "utf8")) as TestReport;
  } catch {
    pyReport = undefined;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (!pyReport) {
    const why = run.error
      ? `cannot start ${python}: ${run.error}`
      : /No module named tapaworker_testing/.test(run.output)
        ? `tapaworker-testing is not installed for ${python}. Install it (pip install -e ".[dev]") or set TAPAWORKER_PYTHON.`
        : run.output.trim().split("\n").slice(-4).join(" ");
    throw new CliError(`The Python test harness did not produce a report: ${why}`, {
      hint: "Create the project's .venv (python3 -m venv .venv && .venv/bin/pip install -e \".[dev]\") or set TAPAWORKER_PYTHON.",
    });
  }
  // Rebuild through ReportBuilder so the CLI's security results merge in and the summary stays consistent.
  const b = new ReportBuilder();
  for (const section of pyReport.sections) {
    for (const check of section.checks) b.add(section.name, check.name, check.status, check.message);
  }
  progress("Running security checks");
  await runSecurityChecks(projectDir, b, { offline: options.offline ?? false });
  const report = b.build({
    resource: pyReport.resource,
    sdk: pyReport.sdk,
    ...(options.generatedAt ? { generatedAt: options.generatedAt } : { generatedAt: pyReport.generated_at }),
  });
  const unit: UnitTestResult = { ran: !options.skipUnit, passed: 0, failed: 0, skipped: 0, failures: [], output: run.output };
  return { report, projectDir, unit };
}

export async function runTestSuite(options: SuiteOptions = {}): Promise<SuiteResult> {
  const progress = options.onProgress ?? (() => undefined);
  const b = new ReportBuilder();
  const project = openProject(options.project);
  if (project.language === "python" && !options.action) return runPythonSuite(project.dir, options);
  const v = project.validation;
  const language = project.language ?? "typescript";
  const sdkDefault = {
    language,
    name: language === "python" ? "tapaworker-resource-sdk" : "@tapaworker/resource-sdk",
    version: "unknown",
  } as TestReport["sdk"];
  const meta = (sdk = sdkDefault) => ({
    resource: { id: String(v.manifest?.id ?? "unknown"), version: String(v.manifest?.version ?? "0.0.0") },
    sdk,
    ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
  });

  // 1. Manifest Validation --------------------------------------------------------------------------------------
  progress("Validating the manifest");
  if (v.errors.length === 0) b.pass("Manifest Validation", "schema and semantic rules");
  for (const e of v.errors) b.fail("Manifest Validation", e.code, `${e.message}${e.line ? ` (${e.file}:${e.line})` : ""}`);
  for (const w of v.warnings) {
    if (w.code === "example_invalid") continue; // reported under Input/Output Validation
    b.warn("Manifest Validation", w.code, w.message);
  }
  const m = project.resolved;
  if (!m) {
    for (const s of ["Action Registration", "Input Validation", "Output Validation", "Permission Validation", "Security Checks", "Execution Tests"] as const) {
      b.skip(s, "not run", "the manifest is invalid; fix it first (tapaworker validate)");
    }
    return { report: b.build(meta()), projectDir: project.dir };
  }
  const actions = (m.actions ?? []).filter((a) => !options.action || a.id === options.action);
  if (options.action && actions.length === 0) {
    throw new CliError(`No action "${options.action}" in the manifest`, { hint: `Actions: ${(m.actions ?? []).map((a) => a.id).join(", ")}` });
  }

  // Static example checks (from validation).
  for (const w of v.warnings.filter((x) => x.code === "example_invalid")) {
    b.fail(w.path.endsWith("/output") ? "Output Validation" : "Input Validation", "example matches schema", w.message);
  }

  // 2. Action Registration ----------------------------------------------------------------------------------------
  progress(language === "typescript" ? "Building the resource" : "Starting the Python runner");
  let target: RunnerTarget | undefined;
  let described: Record<string, unknown> | undefined;
  let sdk = sdkDefault;
  try {
    target = await prepareTarget(project.dir, m, "test");
  } catch (err) {
    b.fail("Action Registration", "build", (err as Error).message);
  }
  if (target) {
    progress("Describing the resource");
    const d = await callRunner(target, { protocol: "tapaworker.describe/1" });
    if (d.protocolError || !d.response) {
      b.fail("Action Registration", "runner responds", `${d.protocolError ?? "no response"}${d.stderr ? `: ${d.stderr.trim().split("\n").slice(-2).join(" ")}` : ""}`);
      target = undefined;
    } else if (d.response.status !== "ok") {
      const err = (d.response.error ?? {}) as { code?: string; message?: string };
      b.fail("Action Registration", "handlers match the manifest", `${err.code ?? "error"}: ${err.message ?? ""}`);
      target = undefined;
    } else {
      described = d.response;
      const s = d.response.sdk as TestReport["sdk"] | undefined;
      if (s) sdk = s;
      b.pass("Action Registration", "handlers match the manifest", `${(m.actions ?? []).length} action(s)`);
      if (m.runtime) {
        for (const a of actions) b.pass("Action Registration", `action ${a.id} registered`);
      } else b.pass("Action Registration", "content-only skill", "no code to register");
      // TypeScript: compare the code's schemas (from zod) with the manifest's.
      for (const h of (d.response["x-handlers"] as Array<{ id: string; input_schema?: Record<string, unknown> }> | undefined) ?? []) {
        const ma = (m.actions ?? []).find((a) => a.id === h.id);
        if (!ma || !h.input_schema) continue;
        const keys = (s: unknown) => Object.keys(((s as { properties?: object } | undefined)?.properties ?? {}) as object).sort().join(",");
        if (keys(h.input_schema) !== keys(ma.input_schema)) {
          b.warn("Input Validation", `${h.id}: code and manifest schemas agree`, `code input fields [${keys(h.input_schema)}] differ from input_schema [${keys(ma.input_schema)}]`);
        }
      }
    }
  }

  // 3-6. Probes through the runner ---------------------------------------------------------------------------------
  if (target && m.runtime) {
    progress("Running conformance fixtures");
    const fixtures = await runInvokeConformance(target, m, { kinds: ["generic"], filter: (f) => f.name !== "describe" });
    b.pass("Action Registration", "conformance: describe", "resolved manifest with inline schemas");
    for (const r of fixtures) {
      const section = FIXTURE_SECTION[r.name] ?? "Execution Tests";
      b.add(section, `conformance: ${r.name}`, r.status, r.message);
    }

    const placeholders = placeholderConfig(m);
    for (const a of actions) {
      progress(`Checking ${a.id}`);
      // Input Validation: the SDK must reject input that does not match input_schema.
      const bad = await callRunner(target, baseRequest(m, a.id, ["not", "an", "object"], placeholders));
      const code = (bad.response?.error as { code?: string } | undefined)?.code;
      if (code === "INVALID_INPUT") b.pass("Input Validation", `${a.id}: rejects a non-object input`);
      else b.fail("Input Validation", `${a.id}: rejects a non-object input`, `expected INVALID_INPUT, got ${code ?? bad.protocolError ?? String(bad.response?.status)}`);
      const required = ((a.input_schema as { required?: string[] }).required ?? []).length;
      if (required > 0) {
        const empty = await callRunner(target, baseRequest(m, a.id, {}, placeholders));
        const c2 = (empty.response?.error as { code?: string } | undefined)?.code;
        if (c2 === "INVALID_INPUT") b.pass("Input Validation", `${a.id}: rejects missing required fields`);
        else b.fail("Input Validation", `${a.id}: rejects missing required fields`, `expected INVALID_INPUT for {}, got ${c2 ?? String(empty.response?.status)}`);
      }
      // Permission Validation: without grants the action must be denied before it runs.
      if (a.permissions.length > 0) {
        const denied = await callRunner(target, baseRequest(m, a.id, {}, { ...placeholders, permissions: [] }));
        const c3 = (denied.response?.error as { code?: string } | undefined)?.code;
        if (c3 === "PERMISSION_DENIED") b.pass("Permission Validation", `${a.id}: denied without ${a.permissions.join(", ")}`);
        else b.fail("Permission Validation", `${a.id}: denied without ${a.permissions.join(", ")}`, `expected PERMISSION_DENIED, got ${c3 ?? String(denied.response?.status)}`);
      } else {
        b.pass("Permission Validation", `${a.id}: needs no permissions`);
      }
    }
    if (m.permissions.some((p) => p.startsWith("internet."))) {
      b.pass("Permission Validation", "network allowlist", m.network.allow.join(", "));
    }

    // Examples: executed for side_effects none (SPEC 2.3), compared when an output is given.
    const local = loadLocalSettings(project.dir, m.configuration);
    for (const a of actions) {
      for (const ex of a.examples ?? []) {
        const name = `${a.id}: example "${ex.name}"`;
        if (a.side_effects !== "none") {
          b.skip("Execution Tests", name, `not executed: side_effects is ${a.side_effects} (cover it with unit tests and mocks)`);
          continue;
        }
        if (local.missing.length > 0) {
          b.warn("Execution Tests", name, `not executed: set ${local.missing.join(", ")} in config.yaml / .env`);
          continue;
        }
        const res = await callRunner(target, baseRequest(m, a.id, ex.input, { config: local.config, secrets: local.secrets }));
        const r = res.response;
        if (!r || r.status !== "ok") {
          const e = (r?.error ?? {}) as { code?: string; message?: string };
          const section = e.code === "INVALID_OUTPUT" ? "Output Validation" : "Execution Tests";
          b.fail(section, name, `${e.code ?? res.protocolError ?? "error"}: ${e.message ?? ""}`);
          continue;
        }
        const schemaErr = validateAgainst(a.output_schema as Record<string, unknown>, r.output);
        if (schemaErr) b.fail("Output Validation", `${name} output matches output_schema`, schemaErr);
        else b.pass("Output Validation", `${name} output matches output_schema`);
        if (ex.output !== undefined) {
          if (deepEqual(r.output, ex.output)) b.pass("Execution Tests", `${name} returns the expected output`);
          else b.fail("Execution Tests", `${name} returns the expected output`, `expected ${JSON.stringify(ex.output)}, got ${JSON.stringify(r.output)}`);
        } else b.pass("Execution Tests", `${name} runs`);
      }
    }
    if (!b.has("Output Validation")) {
      b.skip("Output Validation", "runtime output checks", "no examples ran; the SDK still validates every output at invocation time");
    }
  } else if (m.runtime) {
    for (const s of ["Input Validation", "Output Validation", "Permission Validation"] as const) {
      if (!b.has(s)) b.skip(s, "not run", "the resource could not be started");
    }
  } else {
    for (const s of ["Input Validation", "Output Validation", "Permission Validation"] as const) b.skip(s, "not applicable", "content-only skill");
  }

  // Security Checks ---------------------------------------------------------------------------------------------------
  progress("Running security checks");
  await runSecurityChecks(project.dir, b, { offline: options.offline ?? false });

  // Execution Tests: the project's own tests --------------------------------------------------------------------------
  let unit: UnitTestResult | undefined;
  if (options.skipUnit) b.skip("Execution Tests", "unit tests", "skipped (--skip-unit)");
  else if (m.runtime) {
    progress(language === "python" ? "Running pytest" : "Running unit tests");
    const testsDir = m.tests.directory;
    unit = language === "python" ? await runPythonTests(project.dir, testsDir, options.action) : await runTypeScriptTests(project.dir, testsDir, options.action);
    if (!unit.ran && unit.failed === 0) b.warn("Execution Tests", "unit tests", unit.reason ?? "no tests ran");
    else {
      for (const f of unit.failures) b.fail("Execution Tests", `unit test: ${f.name}`, f.message);
      if (unit.failed > unit.failures.length) b.fail("Execution Tests", "unit tests", `${unit.failed} failing (see --verbose output)`);
      if (unit.failed === 0) b.pass("Execution Tests", "unit tests", `${unit.passed} passed${unit.skipped ? `, ${unit.skipped} skipped` : ""}`);
    }
  }

  return { report: b.build(meta(sdk)), projectDir: project.dir, ...(unit ? { unit } : {}), manifest: m, ...(described ? { described } : {}), ...(target ? { target } : {}) };
}
