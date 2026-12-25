/** Access to the canonical spec files bundled with this package (copied from the repo's spec/). */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

export type Effect = "none" | "read" | "write" | "external";
export type Risk = "low" | "medium" | "high";

export interface PermissionInfo {
  description: string;
  risk: Risk;
  effect: Effect;
  implies: string[];
  enforced_by?: string;
  /** Whether registry-published code resources may declare it in this registry release (spec 1.1+). */
  registry?: "supported" | "not_supported_yet";
  /** Default per-install limits of a counted platform permission (spec 1.1+). */
  limits?: { per_call: number; per_day: number };
}

export interface ErrorCodeInfo {
  retryable: boolean;
  description: string;
}

/** Directory holding the spec files. Override with TAPAWORKER_SPEC_DIR (useful while editing the spec). */
export function specDir(): string {
  const override = process.env.TAPAWORKER_SPEC_DIR;
  if (override) return override;
  const here = dirname(fileURLToPath(import.meta.url));
  // src/ and dist/ both sit one level below the package root.
  const bundled = join(here, "..", "spec");
  if (existsSync(join(bundled, "manifest.schema.json"))) return bundled;
  const repo = join(here, "..", "..", "..", "spec");
  if (existsSync(join(repo, "manifest.schema.json"))) return repo;
  throw new Error(`TapAworker spec files not found (looked in ${bundled} and ${repo}). Run "npm run sync-spec".`);
}

const cache = new Map<string, unknown>();
function load<T>(file: string, kind: "json" | "yaml" | "text"): T {
  const key = `${specDir()}::${file}`;
  if (!cache.has(key)) {
    const text = readFileSync(join(specDir(), file), "utf8");
    cache.set(key, kind === "json" ? JSON.parse(text) : kind === "yaml" ? parseYaml(text) : text.trim());
  }
  return cache.get(key) as T;
}

export const manifestJsonSchema = (): Record<string, unknown> => load("manifest.schema.json", "json");
export const invokeRequestSchema = (): Record<string, unknown> => load("invoke-request.schema.json", "json");
export const invokeResponseSchema = (): Record<string, unknown> => load("invoke-response.schema.json", "json");
export const describeSchema = (): Record<string, unknown> => load("describe.schema.json", "json");
export const specVersion = (): string => load("VERSION", "text");
/** The platform gateway schema (SPEC.md section 3.4): per-op requests and responses, limits, reasons. */
export const platformGatewaySchema = (): Record<string, unknown> => load("platform-gateway.schema.json", "json");

export function permissionVocabulary(): Record<string, PermissionInfo> {
  return load<{ permissions: Record<string, PermissionInfo> }>("permissions.yaml", "yaml").permissions;
}

export function errorCodes(): Record<string, ErrorCodeInfo> {
  return load<{ codes: Record<string, ErrorCodeInfo> }>("error-codes.yaml", "yaml").codes;
}

/** Permissions code resources published through the registry may declare in this registry release. */
export function registrySupportedPermissions(): string[] {
  return Object.entries(permissionVocabulary())
    .filter(([, p]) => p.registry === "supported")
    .map(([name]) => name);
}

/** Manifest schema_version values this validator accepts. */
export const SUPPORTED_SCHEMA_VERSIONS = ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9", "1.10", "1.11", "1.12"] as const;

export const EFFECT_ORDER: Record<Effect, number> = { none: 0, read: 1, write: 2, external: 3 };
export const RISK_ORDER: Record<Risk, number> = { low: 0, medium: 1, high: 2 };
