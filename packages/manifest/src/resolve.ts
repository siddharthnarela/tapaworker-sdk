/** Resolve a manifest: apply defaults and inline every schema (the describe/1 and manifest.json form). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceManifest } from "./generated/manifest.js";

export type ResolvedManifest = ResourceManifest & {
  network: { allow: string[] };
  configuration: { required: ConfigEntryResolved[]; optional: ConfigEntryResolved[] };
  auth: NonNullable<ResourceManifest["auth"]>;
  execution: { timeout_seconds: number; memory_mb: number; retries: { max: number; backoff: "none" | "fixed" | "exponential" } };
  tests: { directory: string };
  docs: { readme: string };
};

export interface ConfigEntryResolved {
  key: string;
  description: string;
  secret: boolean;
  default?: unknown;
  example?: string;
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

export interface ResolveOptions {
  /** Project root, to read schema files referenced by path. */
  projectDir?: string;
  /** Already-loaded schema files keyed by relative path (from validation). */
  schemaFiles?: Record<string, Record<string, unknown>>;
}

/** Apply defaults and inline schema files. The input must already be valid. */
export function resolveManifest(manifest: ResourceManifest, options: ResolveOptions = {}): ResolvedManifest {
  const m = structuredClone(manifest) as Obj;
  const loadSchema = (ref: unknown): unknown => {
    if (typeof ref !== "string") return ref;
    const cached = options.schemaFiles?.[ref];
    if (cached) return structuredClone(cached);
    if (!options.projectDir) throw new Error(`Cannot inline schema ${ref} without a project directory`);
    return JSON.parse(readFileSync(join(options.projectDir, ref), "utf8"));
  };

  const network = asObj(m.network);
  m.network = { ...network, allow: Array.isArray(network.allow) ? network.allow : [] };

  const configuration = asObj(m.configuration);
  const entries = (v: unknown) =>
    (Array.isArray(v) ? v : []).map((e) => {
      const entry = asObj(e);
      return { ...entry, secret: entry.secret === true };
    });
  m.configuration = { required: entries(configuration.required), optional: entries(configuration.optional) };

  m.auth = m.auth ? { ...asObj(m.auth) } : { type: "none" };
  const execution = asObj(m.execution);
  const retries = asObj(execution.retries);
  m.execution = {
    timeout_seconds: (execution.timeout_seconds as number | undefined) ?? 30,
    memory_mb: (execution.memory_mb as number | undefined) ?? 256,
    retries: { max: (retries.max as number | undefined) ?? 0, backoff: (retries.backoff as string | undefined) ?? "exponential" },
  };
  m.tests = { directory: (asObj(m.tests).directory as string | undefined) ?? "tests" };
  m.docs = { readme: (asObj(m.docs).readme as string | undefined) ?? "README.md" };

  if (m.runtime) {
    const rt = asObj(m.runtime);
    m.runtime = { ...rt, export: rt.export ?? (rt.language === "python" ? "resource" : "default") };
  }
  if (Array.isArray(m.actions)) {
    m.actions = m.actions.map((a) => {
      const action = asObj(a);
      return { ...action, input_schema: loadSchema(action.input_schema), output_schema: loadSchema(action.output_schema) };
    });
  }
  if (Array.isArray(m.steps)) {
    m.steps = m.steps.map((s) => {
      const step = asObj(s);
      return { ...step, with: step.with ?? {}, on_error: step.on_error ?? "fail" };
    });
  }
  return m as unknown as ResolvedManifest;
}
