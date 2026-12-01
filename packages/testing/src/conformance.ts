/** Runs spec/conformance fixtures: invoke fixtures through the runner, manifest fixtures through the validator. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  describeSchema,
  invokeResponseSchema,
  jsonSchemaAjv,
  specDir,
  validateManifestText,
  type ResolvedManifest,
} from "@tapaworker/manifest";
import { callRunner, type AnyRunnerTarget, type RunnerResult } from "./process.js";

export interface InvokeFixture {
  name: string;
  description?: string;
  target: "any" | "conformance-resource";
  requires?: string[];
  request?: unknown;
  raw_stdin?: string;
  expect: Record<string, unknown>;
  file: string;
}

export interface ConformanceResult {
  name: string;
  status: "passed" | "failed" | "skipped";
  message: string;
  durationMs?: number;
}

export function conformanceDir(): string {
  return join(specDir(), "conformance");
}

export function loadInvokeFixtures(kind: "generic" | "conformance"): InvokeFixture[] {
  const dir = join(conformanceDir(), "invoke", kind);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ ...(JSON.parse(readFileSync(join(dir, f), "utf8")) as Omit<InvokeFixture, "file">), file: join(dir, f) }));
}

/** Replace substitution tokens ($RESOURCE_ID, $NOW+30000, ...) in string values equal to a token. */
export function substituteTokens(value: unknown, manifest: ResolvedManifest, now = Date.now()): unknown {
  const actions = manifest.actions ?? [];
  const required = manifest.configuration?.required ?? [];
  const tokens: Record<string, () => unknown> = {
    $RESOURCE_ID: () => manifest.id,
    $RESOURCE_VERSION: () => manifest.version,
    $FIRST_ACTION: () => actions[0]?.id ?? "no_actions",
    $PERMISSIONED_ACTION: () => actions.find((a) => a.permissions.length > 0)?.id ?? "no_permissioned_action",
    $ALL_PERMISSIONS: () => [...manifest.permissions],
    $REQUIRED_CONFIG: () => Object.fromEntries(required.filter((e) => !e.secret).map((e) => [e.key, "conformance-value"])),
    $REQUIRED_SECRETS: () => Object.fromEntries(required.filter((e) => e.secret).map((e) => [e.key, "conformance-value"])),
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (tokens[v]) return (tokens[v] as () => unknown)();
      const m = /^\$NOW([+-])(\d+)$/.exec(v);
      if (m) return m[1] === "+" ? now + Number(m[2]) : now - Number(m[2]);
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

let responseValidators: { invoke: (v: unknown) => string | undefined; describe: (v: unknown) => string | undefined } | undefined;
function validators() {
  if (!responseValidators) {
    const ajv = jsonSchemaAjv();
    const strip = (s: Record<string, unknown>) => {
      const { $schema: _a, $id: _b, ...rest } = s;
      return rest;
    };
    const inv = ajv.compile(strip(invokeResponseSchema()));
    const desc = ajv.compile({ $defs: describeSchema().$defs, $ref: "#/$defs/response" });
    const wrap = (fn: typeof inv) => (v: unknown) =>
      fn(v) ? undefined : (fn.errors ?? []).slice(0, 3).map((e) => `${e.instancePath || "(root)"} ${e.message}`).join("; ");
    responseValidators = { invoke: wrap(inv), describe: wrap(desc) };
  }
  return responseValidators;
}

/** Check one runner result against a fixture's `expect` block. Returns failure messages. */
export function checkExpectations(result: RunnerResult, expect: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (result.protocolError || !result.response) {
    return [result.protocolError ?? "no response", result.stderr.trim().split("\n").slice(-3).join(" | ")].filter(Boolean);
  }
  const res = result.response;
  const schemaError = res.protocol === "tapaworker.describe/1" ? validators().describe(res) : validators().invoke(res);
  if (schemaError) problems.push(`response does not match the protocol schema: ${schemaError}`);
  for (const key of ["status", "invocation_id", "protocol"] as const) {
    if (key in expect && res[key] !== expect[key]) problems.push(`${key}: expected ${JSON.stringify(expect[key])}, got ${JSON.stringify(res[key])}`);
  }
  const err = (res.error ?? {}) as Record<string, unknown>;
  const expErr = expect.error as Record<string, unknown> | undefined;
  if (expErr) {
    for (const key of ["code", "retryable"]) {
      if (key in expErr && err[key] !== expErr[key]) {
        problems.push(`error.${key}: expected ${JSON.stringify(expErr[key])}, got ${JSON.stringify(err[key])}${err.message ? ` (${String(err.message)})` : ""}`);
      }
    }
  }
  if ("output" in expect && !deepEqual(res.output, expect.output)) {
    problems.push(`output: expected ${JSON.stringify(expect.output)}, got ${JSON.stringify(res.output)}`);
  }
  if (expect.manifest && typeof expect.manifest === "object") {
    const m = (res.manifest ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(expect.manifest)) {
      if (!deepEqual(m[k], v)) problems.push(`manifest.${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(m[k])}`);
    }
  }
  if (expect.inline_schemas === true) {
    const actions = (((res.manifest ?? {}) as Record<string, unknown>).actions ?? []) as Array<Record<string, unknown>>;
    for (const a of actions) {
      for (const key of ["input_schema", "output_schema"]) {
        if (!a[key] || typeof a[key] !== "object") problems.push(`action ${String(a.id)}: ${key} is not inlined`);
      }
    }
  }
  if (Array.isArray(expect.not_contains)) {
    for (const s of expect.not_contains as string[]) {
      if (result.stdout.includes(s)) problems.push(`stdout leaks a value that must be redacted`);
      if (result.stderr.includes(s)) problems.push(`stderr leaks a value that must be redacted`);
    }
  }
  if (typeof expect.min_logs === "number") {
    const logs = Array.isArray(res.logs) ? res.logs.length : 0;
    if (logs < expect.min_logs) problems.push(`expected at least ${expect.min_logs} log entries, got ${logs}`);
  }
  if (typeof expect.usage_external_calls === "number") {
    const calls = ((res.usage ?? {}) as Record<string, unknown>).external_calls;
    if (calls !== undefined && calls !== expect.usage_external_calls) {
      problems.push(`usage.external_calls: expected ${expect.usage_external_calls}, got ${JSON.stringify(calls)}`);
    }
  }
  return problems;
}

export interface InvokeConformanceOptions {
  kinds?: Array<"generic" | "conformance">;
  /** Only run fixtures whose name matches. */
  filter?: (fixture: InvokeFixture) => boolean;
  onResult?: (result: ConformanceResult) => void;
}

/**
 * Run invoke fixtures against a project through its runner: a local process (`RunnerTarget`) or any async
 * invoke function (`customRunnerTarget(fn)`, e.g. a deployed AWS Lambda).
 */
export async function runInvokeConformance(
  target: AnyRunnerTarget,
  manifest: ResolvedManifest,
  options: InvokeConformanceOptions = {},
): Promise<ConformanceResult[]> {
  const fixtures = (options.kinds ?? ["generic"]).flatMap((k) => loadInvokeFixtures(k)).filter(options.filter ?? (() => true));
  const hasActions = (manifest.actions ?? []).length > 0;
  const hasPermissioned = (manifest.actions ?? []).some((a) => a.permissions.length > 0);
  const results: ConformanceResult[] = [];
  for (const f of fixtures) {
    const requires = f.requires ?? [];
    let result: ConformanceResult;
    if ((requires.includes("actions") && !hasActions) || (requires.includes("permissioned_action") && !hasPermissioned)) {
      result = { name: f.name, status: "skipped", message: `requires ${requires.join(", ")}` };
    } else if (!manifest.runtime && f.request && (f.request as { protocol?: string }).protocol !== "tapaworker.describe/1") {
      result = { name: f.name, status: "skipped", message: "content-only resource (no runtime)" };
    } else {
      const now = Date.now();
      const run =
        f.raw_stdin !== undefined
          ? await callRunner(target, f.raw_stdin, { raw: true })
          : await callRunner(target, substituteTokens(f.request, manifest, now));
      const problems = checkExpectations(run, substituteTokens(f.expect, manifest, now) as Record<string, unknown>);
      result = {
        name: f.name,
        status: problems.length === 0 ? "passed" : "failed",
        message: problems.join("; "),
        durationMs: run.durationMs,
      };
    }
    options.onResult?.(result);
    results.push(result);
  }
  return results;
}

/** Run the manifest fixtures (valid/ must pass, invalid/ must report the expected code). */
export function runManifestConformance(
  validate: (text: string, file: string) => { codes: string[]; valid: boolean } = (text, file) => {
    const r = validateManifestText(text, { file });
    return { valid: r.valid, codes: r.errors.map((e) => e.code) };
  },
): ConformanceResult[] {
  const base = join(conformanceDir(), "manifests");
  const results: ConformanceResult[] = [];
  for (const kind of ["valid", "invalid"] as const) {
    const dir = join(base, kind);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".yaml")).sort()) {
      const text = readFileSync(join(dir, f), "utf8");
      const r = validate(text, f);
      const name = `${kind}/${basename(f)}`;
      if (kind === "valid") {
        results.push({ name, status: r.valid ? "passed" : "failed", message: r.valid ? "" : `unexpected errors: ${r.codes.join(", ")}` });
      } else {
        const expected = /^#\s*expected_error:\s*([a-z_]+)/m.exec(text)?.[1];
        const ok = !r.valid && (!expected || r.codes.includes(expected));
        results.push({ name, status: ok ? "passed" : "failed", message: ok ? "" : `expected ${expected ?? "an error"}, got ${r.codes.join(", ") || "valid"}` });
      }
    }
  }
  return results;
}
