/**
 * Manifest validation: schema_version gate, JSON Schema (spec/manifest.schema.json) and the semantic rules of
 * SPEC.md section 2.8, with file/line/column and a fix hint for every issue.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import semver from "semver";
import { parseSource, pathToPointer, pointerToPath, type ParsedSource, type PathSegment } from "./source.js";
import {
  EFFECT_ORDER,
  RISK_ORDER,
  SUPPORTED_SCHEMA_VERSIONS,
  manifestJsonSchema,
  permissionVocabulary,
  type Effect,
  type Risk,
} from "./spec.js";
import type { ResourceManifest } from "./generated/manifest.js";

export const MANIFEST_FILENAME = "tapaworker.resource.yaml";

export type Severity = "error" | "warning";

export interface ManifestIssue {
  severity: Severity;
  /** Semantic rule code from SPEC.md 2.8 (e.g. permissions_mismatch), or schema_violation / yaml_syntax. */
  code: string;
  message: string;
  /** JSON Pointer into the manifest ("" is the document root). */
  path: string;
  /** File the issue is in (the manifest, or a referenced schema file). */
  file: string;
  line?: number;
  column?: number;
  /** How to fix it. */
  hint?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ManifestIssue[];
  warnings: ManifestIssue[];
  /** The parsed manifest (present when the YAML parsed, even if invalid). */
  manifest: ResourceManifest | undefined;
  /** Parsed schema files referenced by path, keyed by relative path (project mode). */
  schemaFiles: Record<string, Record<string, unknown>>;
  source: ParsedSource | undefined;
}

export interface ValidateOptions {
  /** File name used in issues. Default "tapaworker.resource.yaml". */
  file?: string;
  /** Project root. When set, referenced files are checked (project mode). */
  projectDir?: string;
}

// ajv-formats is CommonJS; normalise its default export.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (a: Ajv2020) => Ajv2020;

let manifestValidator: ValidateFunction | undefined;
let schemaAjv: Ajv2020 | undefined;

function getManifestValidator(): ValidateFunction {
  if (!manifestValidator) {
    const ajv = new Ajv2020({ allErrors: true, strict: false, verbose: true });
    addFormats(ajv);
    manifestValidator = ajv.compile(manifestJsonSchema());
  }
  return manifestValidator;
}

/** An ajv instance for checking/compiling user JSON Schemas (inline or files). */
export function jsonSchemaAjv(): Ajv2020 {
  if (!schemaAjv) {
    schemaAjv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(schemaAjv);
  }
  return schemaAjv;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) (dp[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const row = dp[i] as number[];
      const prev = dp[i - 1] as number[];
      row[j] = Math.min((prev[j] as number) + 1, (row[j - 1] as number) + 1, (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return (dp[a.length] as number[])[b.length] as number;
}

/** Closest candidate within a small edit distance, for "did you mean" hints. */
export function didYouMean(word: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = levenshtein(word.toLowerCase(), c.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best !== undefined && bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : undefined;
}

const describePath = (path: readonly PathSegment[]): string => {
  if (path.length === 0) return "top level";
  let out = "";
  for (const p of path) out += typeof p === "number" ? `[${p}]` : out ? `.${p}` : p;
  return out;
};

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "a list";
  if (typeof v === "object") return "a mapping";
  if (typeof v === "string") return `the string ${JSON.stringify(v.length > 40 ? v.slice(0, 40) + "…" : v)}`;
  return `${typeof v} ${JSON.stringify(v)}`;
}

/** Messages for patterns, keyed by the end of the failing schemaPath. */
const PATTERN_HINTS: Array<[RegExp, string, string?]> = [
  [/\/properties\/id\/pattern$/, "must be 3-63 characters: lowercase letters, digits and hyphens, starting with a letter", "e.g. weather-tool"],
  [/\$defs\/semver\/pattern$/, "must be a semantic version", "e.g. 1.0.0 or 2.1.0-beta.1"],
  [/\$defs\/semverRange\/pattern$/, "must be a version range", 'e.g. "^1.2.0", "~1.2.3", ">=1.0.0 <2.0.0" or "1.x"'],
  [/\$defs\/relativePath\/pattern$/, "must be a path relative to the project root (no leading /, no '..')", "e.g. schemas/get_forecast.input.json"],
  [/\$defs\/markdownPath\/allOf\/1\/pattern$/, "must be a Markdown file ending in .md", "e.g. SKILL.md"],
  [/\$defs\/permission\/pattern$/, 'must look like "<area>.<verb>"', "e.g. internet.read (see spec/permissions.yaml)"],
  [/\$defs\/action\/properties\/id\/pattern$/, "must be snake_case: lowercase letters, digits and _, starting with a letter", "e.g. get_forecast"],
  [/\$defs\/workflowStep\/properties\/id\/pattern$/, "must be snake_case: lowercase letters, digits and _, starting with a letter", "e.g. lookup"],
  [/\$defs\/workflowStep\/properties\/uses\/pattern$/, 'must be "action:<action_id>" or "<resource-id>@<range>#<action>"', "e.g. action:normalise_lead or crm-lookup@^1.2.0#find_contact"],
  [/\/network\/properties\/allow\/items\/pattern$/, "must be a hostname like api.example.com or *.example.com", "No scheme (https://), port, path, IP address or bare *."],
  [/\$defs\/configEntry\/properties\/key\/pattern$/, "must start with a letter and contain only letters, digits and _", "e.g. api_key"],
  [/\/license\/pattern$/, "must be an SPDX license expression", 'e.g. "Apache-2.0", "MIT" or "proprietary"'],
  [/\/runtime\/allOf\/0\/then\/properties\/entry\/pattern$/, "must be a .py file for python resources", "e.g. src/resource.py"],
  [/\/runtime\/allOf\/1\/then\/properties\/entry\/pattern$/, "must be a .ts, .mts, .js or .mjs file for typescript resources", "e.g. src/index.ts"],
  [/\/accepts\/items\/pattern$/, 'must be a MIME type like "text/plain" or "text/*"'],
  [/\/oauth2\/properties\/(authorize_url|token_url)\/pattern$/, "must be an https:// URL"],
  [/\/(homepage|url)\/pattern$/, "must be an http(s):// URL"],
];

/** Messages for `not` / `required` failures in conditional parts of the schema. */
const CONDITIONAL_MESSAGES: Array<[RegExp, string, string]> = [
  [/^#\/allOf\/0\/then\/not$/, "A content-only skill must not declare runtime", "Remove runtime, or add actions to make it a skill with code."],
  [/^#\/allOf\/1\/else\/not$/, "instructions is only allowed when type is skill", "Remove instructions, or change type to skill."],
  [/^#\/allOf\/2\/else\/not$/, "steps is only allowed when type is workflow", "Remove steps, or change type to workflow."],
  [/^#\/allOf\/3\/else\/allOf\/0\/not$/, "accepts is only allowed when type is knowledge_processor", "Remove accepts, or change type."],
  [/^#\/allOf\/3\/else\/allOf\/1\/not$/, "produces is only allowed when type is knowledge_processor", "Remove produces, or change type."],
  [/\/auth\/else\/not$/, "auth.oauth2 is only allowed when auth.type is oauth2", "Remove auth.oauth2, or set auth.type: oauth2."],
  [/\$defs\/configEntry\/then\/not$/, "A secret configuration entry must not have a default", "Remove default; secrets are entered by the workspace."],
];

const REQUIRED_HINTS: Array<[RegExp, string]> = [
  [/^#\/allOf\/0\/then\/required$/, "A skill without actions is content-only and needs instructions (e.g. instructions: SKILL.md)."],
  [/^#\/allOf\/0\/else\/required$/, "Every resource except a content-only skill needs runtime and at least one action."],
  [/^#\/allOf\/2\/then\/required$/, "A workflow needs steps (see SPEC.md 'Workflows')."],
  [/^#\/allOf\/3\/then\/required$/, 'A knowledge_processor needs accepts (MIME types) and produces (e.g. [chunks]).'],
  [/\/auth\/then\/required$/, "auth.type oauth2 needs auth.oauth2 {provider, scopes}."],
  [/\/oauth2\/then\/required$/, 'provider "custom" needs authorize_url and token_url.'],
];

interface RawIssue {
  code: string;
  message: string;
  path: PathSegment[];
  target?: "key" | "value";
  hint?: string;
  severity?: Severity;
  file?: string;
  line?: number;
  column?: number;
}

function convertSchemaErrors(errors: ErrorObject[], root: unknown): RawIssue[] {
  const relevant = errors.filter((e) => e.keyword !== "if");
  // Collapse oneOf branches: keep one message per instance path.
  const oneOfPaths = new Set(relevant.filter((e) => e.keyword === "oneOf").map((e) => e.instancePath));
  const out: RawIssue[] = [];
  const seen = new Set<string>();
  const valueAt = (path: PathSegment[]) =>
    path.reduce<unknown>((cur, p) => (cur && typeof cur === "object" ? (cur as Record<string, unknown>)[String(p)] : undefined), root);

  for (const e of relevant) {
    if (oneOfPaths.has(e.instancePath) && e.keyword !== "oneOf") continue;
    let path = pointerToPath(e.instancePath);
    const where = describePath(path);
    const value = valueAt(path);
    const parent = (e.parentSchema ?? {}) as { description?: string; properties?: Record<string, { description?: string }> };
    let message: string;
    let hint: string | undefined;
    let target: "key" | "value" = "value";

    switch (e.keyword) {
      case "additionalProperties": {
        const key = String((e.params as { additionalProperty: string }).additionalProperty);
        path = [...path, key];
        target = "key";
        message = `Unknown key "${key}"${where === "top level" ? "" : ` in ${where}`}`;
        const known = Object.keys(parent.properties ?? {});
        const guess = didYouMean(key, known);
        hint = guess ? `Did you mean "${guess}"? Custom keys must start with "x-".` : `Allowed keys: ${known.join(", ")}. Custom keys must start with "x-".`;
        break;
      }
      case "required": {
        const key = String((e.params as { missingProperty: string }).missingProperty);
        message = `Missing required key "${key}"${where === "top level" ? "" : ` in ${where}`}`;
        hint = REQUIRED_HINTS.find(([re]) => re.test(e.schemaPath))?.[1] ?? parent.properties?.[key]?.description;
        break;
      }
      case "enum": {
        const allowed = (e.params as { allowedValues: unknown[] }).allowedValues;
        message = `${where} must be one of: ${allowed.map((a) => JSON.stringify(a)).join(", ")} (got ${typeName(value)})`;
        const guess = typeof value === "string" ? didYouMean(value, allowed.map(String)) : undefined;
        if (guess) hint = `Did you mean "${guess}"?`;
        if (/runtime\/allOf\/\d\/then\/properties\/version\/enum$/.test(e.schemaPath)) {
          hint = `Supported versions: Python 3.11, 3.12, 3.13; Node.js 20, 22. Quote it in YAML (version: "3.12").`;
        }
        break;
      }
      case "const": {
        const expected = (e.params as { allowedValue: unknown }).allowedValue;
        message = `${where} must be ${JSON.stringify(expected)} (got ${typeName(value)})`;
        if (path[0] === "schema_version") hint = 'Quote it so YAML keeps it a string: schema_version: "1.0"';
        break;
      }
      case "type": {
        const expected = (e.params as { type: string | string[] }).type;
        const exp = Array.isArray(expected) ? expected.join(" or ") : expected;
        const article = /^[aeiou]/.test(exp) ? "an" : "a";
        message = `${where} must be ${article} ${exp.replace("object", "mapping").replace("array", "list")} (got ${typeName(value)})`;
        if (exp === "string" && typeof value === "number") hint = `Quote the value in YAML: "${String(value)}"`;
        break;
      }
      case "pattern": {
        const known = PATTERN_HINTS.find(([re]) => re.test(e.schemaPath));
        message = `${where} ${known?.[1] ?? `does not match the expected format`} (got ${typeName(value)})`;
        hint = known?.[2] ?? parent.description;
        break;
      }
      case "oneOf": {
        message = `${where} must be a path to a .json schema file or an inline JSON Schema mapping (got ${typeName(value)})`;
        hint = "e.g. input_schema: schemas/my_action.input.json — the path is relative to the project root, with no '..'.";
        break;
      }
      case "not": {
        const known = CONDITIONAL_MESSAGES.find(([re]) => re.test(e.schemaPath));
        message = known?.[1] ?? `${where} is not allowed here`;
        hint = known?.[2];
        const m = /required":\["([a-z_0-9]+)"\]/.exec(JSON.stringify(e.schema));
        if (m && m[1]) {
          path = [...path, m[1]];
          target = "key";
        }
        break;
      }
      case "uniqueItems": {
        const { i, j } = e.params as { i: number; j: number };
        message = `${where} has duplicate entries (items ${j} and ${i} are the same)`;
        hint = "Remove the duplicate.";
        break;
      }
      case "format": {
        message = `${where} must be a valid ${(e.params as { format: string }).format} (got ${typeName(value)})`;
        break;
      }
      default: {
        const limit = (e.params as { limit?: number }).limit;
        const plural = (n: number | undefined, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
        const phrase: Record<string, string> = {
          minItems: `must have at least ${plural(limit, "item")}`,
          maxItems: `must have at most ${plural(limit, "item")}`,
          minimum: `must be at least ${limit}`,
          maximum: `must be at most ${limit}`,
          minLength: `must be at least ${plural(limit, "character")} long`,
          maxLength: `must be at most ${plural(limit, "character")} long`,
        };
        message = `${where} ${phrase[e.keyword] ?? e.message ?? "is invalid"}`;
        if (e.keyword === "minItems" && path[0] === "actions" && path.length === 1) {
          hint = "Every resource except a content-only skill needs at least one action.";
        }
        if (e.keyword === "maximum" && path.join(".").endsWith("timeout_seconds")) hint = "The platform's hard limit is 900 seconds.";
        if (e.keyword === "minLength" && path[path.length - 1] === "description") hint = "Write at least 10 characters: what it does and when to use it.";
      }
    }
    const key = `${pathToPointer(path)}|${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ code: "schema_violation", message, path, target, ...(hint ? { hint } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Semantic rules (SPEC.md 2.8)

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Whether the manifest's schema_version is this spec minor or a newer one ("1.10" comes after "1.9"). */
const atLeast = (m: Obj, version: string): boolean => {
  const order = SUPPORTED_SCHEMA_VERSIONS as readonly string[];
  return order.indexOf(m.schema_version as string) >= order.indexOf(version);
};
const strs = (v: unknown): string[] => asArr(v).filter((x): x is string => typeof x === "string");

function checkInlineSchema(schema: Obj, path: PathSegment[], isInput: boolean, issues: RawIssue[], file?: string): void {
  const ajv = jsonSchemaAjv();
  const { $schema, ...rest } = schema;
  if ($schema !== undefined && typeof $schema === "string" && !$schema.includes("2020-12")) {
    issues.push({
      code: "invalid_json_schema",
      message: `${describePath(path)} declares $schema ${JSON.stringify($schema)}; schemas must be JSON Schema 2020-12`,
      path: [...path, "$schema"],
      hint: 'Use "$schema": "https://json-schema.org/draft/2020-12/schema" or omit $schema.',
      ...(file ? { file } : {}),
    });
  }
  if (!ajv.validateSchema(rest)) {
    const first = ajv.errors?.[0];
    issues.push({
      code: "invalid_json_schema",
      message: `${describePath(path)} is not a valid JSON Schema 2020-12: ${first ? `${first.instancePath || "(root)"} ${first.message}` : "invalid"}`,
      path: [...path, ...pointerToPath(first?.instancePath ?? "")],
      hint: "Check the keywords against https://json-schema.org/draft/2020-12.",
      ...(file ? { file } : {}),
    });
    return;
  }
  try {
    ajv.compile(rest);
  } catch (err) {
    issues.push({
      code: "invalid_json_schema",
      message: `${describePath(path)} cannot be compiled: ${(err as Error).message}`,
      path,
      hint: "Inline every $ref target under $defs; remote $refs are not supported.",
      ...(file ? { file } : {}),
    });
    return;
  }
  if (isInput && schema.type !== "object") {
    issues.push({
      code: "input_schema_not_object",
      message: `${describePath(path)} must describe an object (type: object)${schema.type !== undefined ? `, not ${JSON.stringify(schema.type)}` : ""}`,
      path: schema.type !== undefined ? [...path, "type"] : path,
      hint: "Wrap the input in an object: {type: object, properties: {...}, required: [...]}.",
      ...(file ? { file } : {}),
    });
  }
}

interface SchemaFileResult {
  issues: RawIssue[];
  schema?: Obj;
}

function loadSchemaFile(projectDir: string, rel: string, manifestPath: PathSegment[], isInput: boolean): SchemaFileResult {
  const full = join(projectDir, rel);
  const issues: RawIssue[] = [];
  if (!existsSync(full) || !statSync(full).isFile()) {
    issues.push({
      code: "file_not_found",
      message: `${describePath(manifestPath)} points to ${rel}, which does not exist`,
      path: manifestPath,
      hint: `Create ${rel} with a JSON Schema, or fix the path (relative to the project root).`,
    });
    return { issues };
  }
  const text = readFileSync(full, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const src = parseSource(text, rel);
    const pos = src.syntaxErrors[0];
    issues.push({
      code: "invalid_json_schema",
      message: `${rel} is not valid JSON: ${(err as Error).message}`,
      path: [],
      file: rel,
      ...(pos ? { line: pos.line, column: pos.column } : {}),
      hint: "Fix the JSON syntax (trailing commas and comments are not allowed).",
    });
    return { issues };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    issues.push({ code: "invalid_json_schema", message: `${rel} must contain a JSON Schema object`, path: [], file: rel });
    return { issues };
  }
  const fileIssues: RawIssue[] = [];
  checkInlineSchema(parsed as Obj, [], isInput, fileIssues, rel);
  for (const i of fileIssues) {
    const src = parseSource(text, rel);
    const pos = src.locate(i.path);
    issues.push({
      ...i,
      message: i.message.replace(/^top level/, rel),
      file: rel,
      path: i.path,
      ...(pos ? { line: pos.line, column: pos.column } : {}),
    });
  }
  return { issues, schema: parsed as Obj };
}

/** Providers the TapAworker platform's Connect buttons offer for auth.type oauth2 (Main contracts.code_resources). */
export const OAUTH_PROVIDERS = ["google", "microsoft", "hubspot", "salesforce", "slack"];
export const MAX_OAUTH_SCOPES = 20;

/** Keys a record already has; a list's field can't use them. */
const RESERVED_RECORD_KEYS = new Set(["stage", "id", "list_id", "created_at", "updated_at"]);
/** Words (in a field's label or key) that a list about job applicants may not have: people are never judged by them. */
const PROTECTED_WORDS = new Set([
  "age", "gender", "sex", "religion", "caste", "race", "ethnicity", "ethnic", "marital", "married", "pregnant", "pregnancy",
  "disability", "disabled", "birth", "birthday", "birthdate", "dob", "nationality", "sexuality", "sexual", "political", "tribe",
  "children", "community",
]);
/** A list that names job applicants is a hiring list, whether or not it says so. */
const HIRING_WORDS = new Set(["candidate", "candidates", "applicant", "applicants", "recruitment", "recruiting", "hiring"]);
const wordsOf = (...texts: unknown[]): string[] => texts.join(" ").toLowerCase().match(/[a-z]+/g) ?? [];

/** Spec 1.10: the lists of records a role keeps (SPEC.md 2.3h). */
function listIssues(m: Obj, role: Obj, base: PathSegment[], issues: RawIssue[]): void {
  const lists = asArr(role.lists).map(asObj);
  if (role.lists !== undefined && !atLeast(m, "1.10")) {
    issues.push({ code: "schema_version_too_low", message: 'lists needs schema_version "1.10"', path: ["schema_version"], hint: 'Set schema_version: "1.10", in quotes.' });
  }
  if (role.helpers !== undefined && !atLeast(m, "1.12")) {
    // spec 1.12: temporary helpers (SPEC.md 2.3i)
    issues.push({ code: "schema_version_too_low", message: 'helpers needs schema_version "1.12"', path: ["schema_version"], hint: 'Set schema_version: "1.12", in quotes.' });
  }
  if (role.channels !== undefined && !atLeast(m, "1.12")) {
    // spec 1.12: where the Worker can write to people (SPEC.md 2.3k)
    issues.push({ code: "schema_version_too_low", message: 'channels needs schema_version "1.12"', path: ["schema_version"], hint: 'Set schema_version: "1.12", in quotes.' });
  }
  for (const key of ["id", "name"] as const) {
    const seen = new Set<string>();
    lists.forEach((l, i) => {
      const v = String(l[key]).trim().toLowerCase();
      if (seen.has(v)) issues.push({ code: "duplicate_list_id", message: `Two lists have the same ${key} "${String(l[key])}"`, path: [...base, i, key], hint: `Give every list its own ${key}.` });
      seen.add(v);
    });
  }
  lists.forEach((l, i) => {
    const at = [...base, i];
    const bad = (message: string, path: PathSegment[], hint: string) => issues.push({ code: "list_invalid", message: `List "${String(l.id)}": ${message}`, path: [...at, ...path], hint });
    for (const what of ["fields", "stages"] as const) {
      const keys = new Set<string>();
      const labels = new Set<string>();
      asArr(l[what]).map(asObj).forEach((r, j) => {
        const label = String(r.label).trim().toLowerCase();
        if (keys.has(String(r.key)) || labels.has(label)) bad(`two ${what} have the same key or label ("${String(r.label)}")`, [what, j], "Give each its own key and label.");
        keys.add(String(r.key));
        labels.add(label);
      });
    }
    const fields = asArr(l.fields).map(asObj);
    if (fields[0] && (fields[0].type ?? "text") !== "text") bad("the first field is the record's name, so it must be type text", ["fields", 0, "type"], "Put a text field first, such as the person's or order's name.");
    fields.forEach((x, j) => {
      const type = x.type ?? "text";
      if (RESERVED_RECORD_KEYS.has(String(x.key))) bad(`"${String(x.key)}" can't be used as a field key`, ["fields", j, "key"], "Choose another key.");
      const options = strs(x.options).map((o) => o.trim().toLowerCase());
      if (type === "choice" && (!options.length || options.includes("") || new Set(options).size !== options.length)) bad(`choice field "${String(x.key)}" needs different options`, ["fields", j, "options"], "List each choice once.");
      if (type !== "choice" && x.options !== undefined) bad(`only a choice field has options ("${String(x.key)}")`, ["fields", j, "options"], "Remove options or set type: choice.");
      if (type !== "money" && x.currency !== undefined) bad(`only a money field has a currency ("${String(x.key)}")`, ["fields", j, "currency"], "Remove currency or set type: money.");
    });
    if (l.hiring === true || wordsOf(l.id, l.name, l.item).some((w) => HIRING_WORDS.has(w))) {
      fields.forEach((x, j) => {
        if (wordsOf(x.label, x.key).some((w) => PROTECTED_WORDS.has(w))) {
          issues.push({ code: "list_protected_field", message: `List "${String(l.id)}" is about job applicants, so it can't have the field "${String(x.label)}"`, path: [...at, "fields", j], hint: "Remove it. Applicants are never judged by age, gender, religion, caste, marital status or similar." });
        }
      });
    }
  });
}

/** Spec 1.12: the results a Worker is hired for (SPEC.md 2.3j). */
function outcomeIssues(m: Obj, role: Obj, base: PathSegment[], issues: RawIssue[]): void {
  if (role.outcomes !== undefined && !atLeast(m, "1.12")) {
    issues.push({ code: "schema_version_too_low", message: 'outcomes needs schema_version "1.12"', path: ["schema_version"], hint: 'Set schema_version: "1.12", in quotes.' });
  }
  const lists = new Map(asArr(role.lists).map(asObj).map((l) => [String(l.id), l]));
  const names = new Set<string>();
  const counted = new Set<string>();
  asArr(role.outcomes).map(asObj).forEach((o, i) => {
    const bad = (key: string, message: string, hint: string) => issues.push({ code: "outcome_invalid", message: `Outcome "${String(o.name)}": ${message}`, path: [...base, i, key], hint });
    const name = String(o.name).trim().toLowerCase();
    const what = JSON.stringify([o.counts ?? null, o.list ?? null, o.stage ?? null]);
    if (names.has(name)) bad("name", "two outcomes have the same name", "Give each its own name.");
    if (counted.has(what)) bad("counts", "another outcome already counts exactly this", "Remove one of them, or count another stage.");
    names.add(name);
    counted.add(what);
    if (o.counts !== "stage" && (o.list !== undefined || o.stage !== undefined)) bad(o.list !== undefined ? "list" : "stage", "only counts: stage has a list or a stage", "Remove it or set counts: stage.");
    else if (o.stage !== undefined && o.list === undefined) bad("stage", "say which list this stage is in", "Add list: with the id of one of the role's lists.");
    else if (o.list !== undefined && !lists.has(String(o.list))) bad("list", `the role has no list "${String(o.list)}"`, "Use the id of one of the role's own lists.");
    else if (o.stage !== undefined && !asArr(lists.get(String(o.list))?.stages).map(asObj).some((s) => s.key === o.stage)) bad("stage", `list "${String(o.list)}" has no stage "${String(o.stage)}"`, "Use the key of one of that list's stages.");
  });
}

function semanticIssues(m: Obj, projectDir: string | undefined, schemaFiles: Record<string, Obj>): RawIssue[] {
  const issues: RawIssue[] = [];
  const vocab = permissionVocabulary();
  const vocabNames = Object.keys(vocab);
  const actions = asArr(m.actions).map(asObj);
  const type = m.type as string;
  const language = asObj(m.runtime).language as string | undefined;
  const contentOnlySkill = type === "skill" && actions.length === 0;

  // duplicate_action_id
  const actionIds = new Map<string, number>();
  actions.forEach((a, i) => {
    const id = a.id as string;
    if (actionIds.has(id)) {
      issues.push({
        code: "duplicate_action_id",
        message: `Action id "${id}" is used twice (actions[${actionIds.get(id)}] and actions[${i}])`,
        path: ["actions", i, "id"],
        hint: "Give every action a unique id.",
      });
    } else actionIds.set(id, i);
  });

  // results (spec 1.3): result types this resource defines
  const results = asArr(m.results).map(asObj);
  if (results.length && !atLeast(m, "1.3")) {
    issues.push({
      code: "schema_version_too_low",
      message: 'results needs schema_version "1.3"',
      path: ["schema_version"],
      hint: 'Set schema_version: "1.3".',
    });
  }
  const resultIds = new Map<string, number>();
  results.forEach((r, i) => {
    const id = String(r.id);
    if (resultIds.has(id)) {
      issues.push({
        code: "duplicate_result_id",
        message: `Result id "${id}" is used twice (results[${resultIds.get(id)}] and results[${i}])`,
        path: ["results", i, "id"],
        hint: "Give every result type a unique id.",
      });
    } else resultIds.set(id, i);
    const schema = asObj(r.schema);
    if (r.schema && typeof r.schema === "object" && !Array.isArray(r.schema)) {
      const before = issues.length;
      checkInlineSchema(schema, ["results", i, "schema"], false, issues);
      if (issues.length === before && schema.type !== "object") {
        issues.push({
          code: "result_schema_not_object",
          message: `Result "${id}" has a schema that does not describe an object`,
          path: ["results", i, "schema", "type"],
          hint: "Use type: object, with the deliverable's fields under properties.",
        });
      }
      if (issues.length === before) {
        asArr(r.examples).forEach((ex, j) => {
          const errs = validateAgainst(schema, ex);
          if (errs) {
            issues.push({
              severity: "warning",
              code: "example_invalid",
              message: `Example ${j + 1} of result "${id}" does not match its schema (${errs})`,
              path: ["results", i, "examples", j],
              hint: "Fix the example or the schema.",
            });
          }
        });
      }
    }
  });

  // evals (spec 1.4): quality tests the platform runs
  const evals = asArr(m.evals);
  if (evals.length && !atLeast(m, "1.4")) {
    issues.push({ code: "schema_version_too_low", message: 'evals needs schema_version "1.4"', path: ["schema_version"], hint: 'Set schema_version: "1.4".' });
  }
  if (type === "policy" && !atLeast(m, "1.5")) {
    issues.push({ code: "schema_version_too_low", message: 'a policy needs schema_version "1.5"', path: ["schema_version"], hint: 'Set schema_version: "1.5".' });
  }
  if (type === "role" && !atLeast(m, "1.6")) {
    issues.push({ code: "schema_version_too_low", message: 'a role needs schema_version "1.6"', path: ["schema_version"], hint: 'Set schema_version: "1.6".' });
  }
  if ((type === "voice" || asObj(m.role).voice !== undefined) && !atLeast(m, "1.7")) {
    issues.push({ code: "schema_version_too_low", message: type === "voice" ? 'a voice needs schema_version "1.7"' : 'role.voice needs schema_version "1.7"', path: ["schema_version"], hint: 'Set schema_version: "1.7".' });
  }
  if (type === "role") listIssues(m, asObj(m.role), ["role", "lists"], issues);
  if (type === "role") outcomeIssues(m, asObj(m.role), ["role", "outcomes"], issues);
  if (type === "worker") listIssues(m, asObj(asObj(m.worker).role), ["worker", "role", "lists"], issues);
  if (type === "worker") outcomeIssues(m, asObj(asObj(m.worker).role), ["worker", "role", "outcomes"], issues);
  // packaged Workers (spec 1.8)
  if (type === "worker") {
    const w = asObj(m.worker);
    if (!atLeast(m, "1.8")) {
      issues.push({ code: "schema_version_too_low", message: 'a packaged Worker needs schema_version "1.8"', path: ["schema_version"], hint: 'Set schema_version: "1.8".' });
    }
    const ids = [...asArr(w.skills), ...asArr(w.policies), ...(w.voice ? [w.voice] : [])].map((x) => String(asObj(x).id));
    const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    if (dup.length) issues.push({ code: "duplicate_part_id", message: `Bundled part ids must be unique: ${[...new Set(dup)].join(", ")}`, path: ["worker"] });
    if (w.voice && asObj(w.role).voice !== undefined) {
      issues.push({ code: "worker_voice_conflict", message: "A Worker with a bundled voice uses it: remove role.voice", path: ["worker", "role", "voice"] });
    }
  }
  if ((type === "skill" || type === "policy" || type === "role" || type === "worker") && actions.length === 0 && evals.length < 3) {
    issues.push({
      severity: "warning",
      code: "evals_missing",
      message: `A content-only ${type} needs at least 3 evals to be published (it has ${evals.length})`,
      path: ["evals"],
      hint: "Add evals: short conversations and what the Worker's replies must or must not contain.",
    });
  }

  // spec 1.9: what an action does outside (effect), and the 2 tests an action that acts outside needs
  const is19 = atLeast(m, "1.9");
  const ownActions = new Set(actions.map((a) => String(a.id)));
  let callsTooLow = false;
  evals.forEach((ev, i) => {
    const x = asObj(asObj(ev).expect);
    const named = [...(typeof x.calls === "string" ? [x.calls] : []), ...strs(x.does_not_call)];
    if ((x.calls !== undefined || x.does_not_call !== undefined) && !is19) callsTooLow = true;
    for (const id of new Set(named)) {
      if (!ownActions.has(id)) {
        issues.push({ code: "unknown_action", message: `Eval "${String(asObj(ev).name)}" names action "${id}", which this resource does not have`, path: ["evals", i, "expect"], hint: `Use one of: ${[...ownActions].join(", ") || "(no actions)"}.` });
      }
    }
  });
  if (callsTooLow) {
    issues.push({ code: "schema_version_too_low", message: 'evals that check tool calls (calls, does_not_call) need schema_version "1.9"', path: ["schema_version"], hint: 'Set schema_version: "1.9".' });
  }
  actions.forEach((a, i) => {
    const eff = a.effect as string | undefined;
    const side = a.side_effects as string;
    const id = String(a.id);
    if (eff !== undefined && !is19) {
      issues.push({ code: "schema_version_too_low", message: `Action "${id}" sets effect, which needs schema_version "1.9"`, path: ["schema_version"], hint: 'Set schema_version: "1.9".' });
    }
    if (eff !== undefined && ["sends", "books", "spends"].includes(eff) && side !== "external") {
      issues.push({ code: "effect_mismatch", message: `Action "${id}" has effect: ${eff}, which acts outside the company, so it needs side_effects: external`, path: ["actions", i, "side_effects"], hint: "Set side_effects: external." });
    }
    if (eff !== undefined && ["writes", "deletes"].includes(eff) && !["write", "external"].includes(side)) {
      issues.push({ code: "effect_mismatch", message: `Action "${id}" has effect: ${eff}, so it needs side_effects: write or external`, path: ["actions", i, "side_effects"], hint: "Set side_effects: external when it changes another system, write when it changes the workspace." });
    }
    if (eff === "spends" && a.requires_approval !== true) {
      issues.push({ code: "approval_required", message: `Action "${id}" spends money, so it must set requires_approval: true`, path: ["actions", i, "requires_approval"], hint: "Set requires_approval: true. A person always approves payments, refunds and purchases." });
    }
    if (side !== "external") return;
    if (eff === undefined && is19) {
      issues.push({ severity: "warning", code: "effect_missing", message: `Action "${id}" acts outside the company but does not say how; it counts as effect: sends`, path: ["actions", i], hint: "Set effect: sends, books, writes, deletes or spends." });
    }
    const asks = evals.some((ev) => asObj(asObj(ev).expect).calls === id);
    const not = evals.some((ev) => strs(asObj(asObj(ev).expect).does_not_call).includes(id));
    if (!asks || !not) {
      const missing = [!asks ? `one where the Worker should use it (expect.calls: ${id})` : "", !not ? `one where it should not (expect.does_not_call: [${id}])` : ""].filter(Boolean).join(" and ");
      issues.push({
        severity: is19 ? "error" : "warning",
        code: "acting_tests_missing",
        message: `Action "${id}" acts outside the company, so it needs 2 evals; add ${missing}`,
        path: ["evals"],
        hint: is19 ? "Tests never really act: the platform reports what would have happened." : 'Set schema_version: "1.9" to write these evals. The registry needs them before publishing.',
      });
    }
  });

  // duplicate_config_key
  const config = asObj(m.configuration);
  const seenKeys = new Map<string, string>();
  for (const group of ["required", "optional"] as const) {
    asArr(config[group]).forEach((entry, i) => {
      const key = asObj(entry).key as string;
      if (seenKeys.has(key)) {
        issues.push({
          code: "duplicate_config_key",
          message: `Configuration key "${key}" appears twice (${seenKeys.get(key)} and configuration.${group}[${i}])`,
          path: ["configuration", group, i, "key"],
          hint: "Each key must be unique across required and optional.",
        });
      } else seenKeys.set(key, `configuration.${group}[${i}]`);
    });
  }

  // unknown_permission
  const checkPerms = (list: unknown, path: PathSegment[]) =>
    strs(list).forEach((p, i) => {
      if (!vocab[p]) {
        const guess = didYouMean(p, vocabNames);
        issues.push({
          code: "unknown_permission",
          message: `Unknown permission "${p}"`,
          path: [...path, i],
          hint: guess ? `Did you mean "${guess}"? See spec/permissions.yaml.` : `Use one of: ${vocabNames.join(", ")}.`,
        });
      }
    });
  checkPerms(m.permissions, ["permissions"]);
  actions.forEach((a, i) => checkPerms(a.permissions, ["actions", i, "permissions"]));

  // permissions_mismatch
  const top = new Set(strs(m.permissions));
  const union = new Set(actions.flatMap((a) => strs(a.permissions)));
  if (contentOnlySkill) {
    if (top.size > 0) {
      issues.push({
        code: "permissions_mismatch",
        message: "A content-only skill has no code, so its permissions must be empty",
        path: ["permissions"],
        hint: "Set permissions: [].",
      });
    }
  } else {
    const extra = [...top].filter((p) => !union.has(p));
    const missing = [...union].filter((p) => !top.has(p));
    if (extra.length > 0 || missing.length > 0) {
      const parts: string[] = [];
      if (missing.length > 0) parts.push(`used by actions but not listed: ${missing.join(", ")}`);
      if (extra.length > 0) parts.push(`listed but used by no action: ${extra.join(", ")}`);
      issues.push({
        code: "permissions_mismatch",
        message: `Top-level permissions must be exactly the union of the actions' permissions (${parts.join("; ")})`,
        path: ["permissions"],
        hint: `Set permissions: [${[...union].sort().join(", ")}]`,
      });
    }
  }

  // network_allow_required
  const allPerms = new Set([...top, ...union]);
  const allow = strs(asObj(m.network).allow);
  if ([...allPerms].some((p) => p.startsWith("internet.")) && allow.length === 0) {
    issues.push({
      code: "network_allow_required",
      message: "internet.* permissions need a non-empty network.allow list",
      path: m.network === undefined ? [] : ["network"],
      hint: "Add the hosts the resource calls, e.g.\nnetwork:\n  allow: [api.example.com]",
    });
  }

  // connects_to (spec 1.11): the outside system it connects to
  if (m.connects_to !== undefined) {
    if (!atLeast(m, "1.11")) {
      issues.push({ code: "schema_version_too_low", message: 'connects_to needs schema_version "1.11"', path: ["schema_version"], hint: 'Set schema_version: "1.11", in quotes.' });
    }
    if (m.runtime === undefined) {
      issues.push({ code: "connects_to_invalid", message: "Only a resource with code connects to another system", path: ["connects_to"], hint: "Put connects_to on the tool or integration the Worker uses." });
    } else if (allow.length === 0) {
      issues.push({ code: "connects_to_invalid", message: "connects_to needs the system's web addresses in network.allow", path: ["connects_to"], hint: "Add them, e.g.\nnetwork:\n  allow: [api.example.com]" });
    }
  }

  allow.forEach((host, i) => {
    if (host.startsWith("*.")) {
      issues.push({
        severity: "warning",
        code: "wildcard_host",
        message: `network.allow entry "${host}" matches every subdomain of ${host.slice(2)}`,
        path: ["network", "allow", i],
        hint: "Prefer exact hosts when you know them; reviewers ask why a wildcard is needed.",
      });
    }
  });

  // Per-action rules
  const execTimeout = (asObj(m.execution).timeout_seconds as number | undefined) ?? 30;
  let tooOldForLong = false;
  actions.forEach((a, i) => {
    const perms = strs(a.permissions).filter((p) => vocab[p]);
    const side = a.side_effects as Effect;
    const strongest = perms.reduce<Effect>((acc, p) => (EFFECT_ORDER[(vocab[p] as { effect: Effect }).effect] > EFFECT_ORDER[acc] ? (vocab[p] as { effect: Effect }).effect : acc), "none");
    if (EFFECT_ORDER[side] < EFFECT_ORDER[strongest]) {
      issues.push({
        code: "side_effects_understated",
        message: `Action "${String(a.id)}" declares side_effects: ${side}, but its permissions allow ${strongest} effects`,
        path: ["actions", i, "side_effects"],
        hint: `Set side_effects: ${strongest} (order: none < read < write < external).`,
      });
    }
    if (a.risk === "high" && a.requires_approval === false) {
      issues.push({
        code: "approval_required",
        message: `Action "${String(a.id)}" has risk: high, so it must set requires_approval: true`,
        path: ["actions", i, "requires_approval"],
        hint: "Set requires_approval: true (a human approves each call), or lower the risk if it is really lower.",
      });
    }
    if (typeof a.timeout_seconds === "number" && a.timeout_seconds > execTimeout) {
      issues.push({
        code: "action_timeout_exceeds_execution",
        message: `Action "${String(a.id)}" has timeout_seconds ${a.timeout_seconds}, more than execution.timeout_seconds (${execTimeout})`,
        path: ["actions", i, "timeout_seconds"],
        hint: `Lower it to ${execTimeout} or less, or raise execution.timeout_seconds.`,
      });
    }
    if (a.background === true && !atLeast(m, "1.2")) {
      issues.push({
        code: "schema_version_too_low",
        message: `Action "${String(a.id)}" sets background, which needs schema_version "1.2"`,
        path: ["schema_version"],
        hint: 'Set schema_version: "1.2".',
      });
    }
    if (((a.timeout_seconds as number | undefined) ?? execTimeout) > 300 && !atLeast(m, "1.12") && !tooOldForLong) {
      tooOldForLong = true; // once, however many actions
      issues.push({
        code: "schema_version_too_low",
        message: 'timeout_seconds over 300 needs schema_version "1.12"',
        path: ["schema_version"],
        hint: 'Set schema_version: "1.12", in quotes, or lower timeout_seconds.',
      });
    }
    if (a.background === true && m.type === "workflow") {
      issues.push({
        code: "background_not_allowed",
        message: `Action "${String(a.id)}" is in a workflow, and workflow actions cannot be background jobs`,
        path: ["actions", i, "background"],
        hint: "Remove background, or move the long job into a resource of its own.",
      });
    }
    if (a.background !== true && ((a.timeout_seconds as number | undefined) ?? execTimeout) > 30) {
      issues.push({
        severity: "warning",
        code: "long_action_not_background",
        message: `Action "${String(a.id)}" may run longer than 30 seconds but is not a background action`,
        path: ["actions", i, "timeout_seconds"],
        hint: "The platform stops other actions after 30 seconds. Set background: true (tasks only, up to 900 s), or lower timeout_seconds.",
      });
    }
    for (const [key, isInput] of [["input_schema", true], ["output_schema", false]] as const) {
      const s = a[key];
      if (s && typeof s === "object" && !Array.isArray(s)) checkInlineSchema(s as Obj, ["actions", i, key], isInput, issues);
      else if (typeof s === "string" && projectDir) {
        const res = loadSchemaFile(projectDir, s, ["actions", i, key], isInput);
        issues.push(...res.issues);
        if (res.schema) schemaFiles[s] = res.schema;
      }
    }
    // Warnings
    const riskiest = perms.reduce<Risk>((acc, p) => (RISK_ORDER[(vocab[p] as { risk: Risk }).risk] > RISK_ORDER[acc] ? (vocab[p] as { risk: Risk }).risk : acc), "low");
    if (RISK_ORDER[a.risk as Risk] < RISK_ORDER[riskiest]) {
      issues.push({
        severity: "warning",
        code: "risk_understated",
        message: `Action "${String(a.id)}" has risk: ${String(a.risk)} but uses a ${riskiest}-risk permission`,
        path: ["actions", i, "risk"],
        hint: `Consider risk: ${riskiest}${riskiest === "high" ? " (and requires_approval: true)" : ""}.`,
      });
    }
    if (a.examples === undefined || asArr(a.examples).length === 0) {
      issues.push({
        severity: "warning",
        code: "examples_missing",
        message: `Action "${String(a.id)}" has no examples`,
        path: ["actions", i, "id"],
        hint: "Add examples: [{name, input, output?}]. Workers and reviewers use them, and tests run them for side_effects: none.",
      });
    }
  });

  // Workflows
  if (type === "workflow") {
    if (!actionIds.has("run")) {
      issues.push({
        code: "workflow_run_action_missing",
        message: 'A workflow needs an action with id "run"',
        path: ["actions"],
        hint: "Add an action `run` whose input_schema/output_schema describe the workflow's input and final output.",
      });
    }
    const declared = new Set(asArr(asObj(m.dependencies).resources).map((r) => asObj(r).id as string));
    const stepIds = new Map<string, number>();
    asArr(m.steps).forEach((s, i) => {
      const step = asObj(s);
      const id = step.id as string;
      if (stepIds.has(id)) {
        issues.push({
          code: "duplicate_step_id",
          message: `Step id "${id}" is used twice (steps[${stepIds.get(id)}] and steps[${i}])`,
          path: ["steps", i, "id"],
          hint: "Give every step a unique id.",
        });
      } else stepIds.set(id, i);
      const uses = String(step.uses);
      if (uses.startsWith("action:")) {
        const target = uses.slice(7);
        if (!actionIds.has(target)) {
          const guess = didYouMean(target, actionIds.keys());
          issues.push({
            code: "unknown_step_action",
            message: `Step "${id}" uses action "${target}", which is not an action of this resource`,
            path: ["steps", i, "uses"],
            hint: guess ? `Did you mean action:${guess}?` : `Actions: ${[...actionIds.keys()].join(", ")}.`,
          });
        } else if (target === "run") {
          issues.push({
            code: "unknown_step_action",
            message: `Step "${id}" uses action:run, which would make the workflow call itself`,
            path: ["steps", i, "uses"],
            hint: "Steps call helper actions or other resources, never run.",
          });
        }
      } else {
        const rid = uses.split("@")[0] as string;
        if (!declared.has(rid)) {
          issues.push({
            code: "undeclared_dependency",
            message: `Step "${id}" uses resource "${rid}", which is not declared in dependencies.resources`,
            path: ["steps", i, "uses"],
            hint: `Add it:\ndependencies:\n  resources:\n    - {id: ${rid}, version: "${uses.split("@")[1]?.split("#")[0] ?? "^1.0.0"}"}`,
          });
        }
      }
    });
  }
  asArr(asObj(m.dependencies).resources).forEach((r, i) => {
    const range = asObj(r).version as string;
    try {
      if (semver.satisfies("999999.0.0", range)) {
        issues.push({
          severity: "warning",
          code: "unbounded_version_range",
          message: `Dependency "${String(asObj(r).id)}" range "${range}" has no upper bound`,
          path: ["dependencies", "resources", i, "version"],
          hint: "A new major version could break this resource; prefer ^x.y.z.",
        });
      }
    } catch {
      /* the schema pattern already reported it */
    }
  });

  // Knowledge processors
  if (type === "knowledge_processor" && !actionIds.has("process")) {
    issues.push({
      code: "knowledge_process_action_missing",
      message: 'A knowledge_processor needs an action with id "process"',
      path: ["actions"],
      hint: "Add an action `process` that takes {document: {content, mime_type}} and returns {chunks, facts?, metadata?}.",
    });
  }

  // auth_secret_missing
  const auth = asObj(m.auth);
  if ((auth.type === "api_key" || auth.type === "basic") && !asArr(config.required).some((e) => asObj(e).secret === true)) {
    issues.push({
      code: "auth_secret_missing",
      message: `auth.type is ${String(auth.type)} but no required configuration entry is secret`,
      path: ["auth", "type"],
      hint: "Add the credential, e.g.\nconfiguration:\n  required:\n    - {key: api_key, description: \"API key from the provider's dashboard\", secret: true}",
    });
  }
  // The TapAworker registry accepts oauth2 for the providers its Connect buttons offer (Main contracts.code_resources
  // OAUTH_PROVIDERS) and refuses others at publish time (registry rule `oauth_not_supported_yet`). Warn here so a
  // developer learns it before uploading; local runs and tests keep working.
  const oauth = asObj(auth.oauth2);
  if (auth.type === "oauth2" && !OAUTH_PROVIDERS.includes(String(oauth.provider ?? ""))) {
    issues.push({
      severity: "warning",
      code: "oauth_not_supported_yet",
      message: `auth.oauth2.provider ${String(oauth.provider ?? "(missing)")} is not offered by the TapAworker registry yet; publishing will be refused`,
      path: ["auth", "oauth2", "provider"],
      hint: `Use one of ${OAUTH_PROVIDERS.join(", ")}, or auth.type api_key (a secret configuration entry).`,
    });
  }
  if (auth.type === "oauth2" && asArr(oauth.scopes).length > MAX_OAUTH_SCOPES) {
    issues.push({
      severity: "warning",
      code: "oauth_not_supported_yet",
      message: `auth.oauth2.scopes asks for ${asArr(oauth.scopes).length} scopes; the registry accepts at most ${MAX_OAUTH_SCOPES}`,
      path: ["auth", "oauth2", "scopes"],
      hint: "Request the fewest scopes that work.",
    });
  }
  if (auth.type === "oauth2" && seenKeys.has("oauth_access_token")) {
    issues.push({
      severity: "warning",
      code: "oauth_token_declared",
      message: "oauth_access_token is injected by the platform for oauth2; do not declare it in configuration",
      path: ["configuration"],
    });
  }

  // dependency_file_mismatch
  const depFile = asObj(m.dependencies).file as string | undefined;
  if (depFile && language) {
    const ok = language === "python" ? depFile !== "package.json" : depFile === "package.json";
    if (!ok) {
      issues.push({
        code: "dependency_file_mismatch",
        message: `dependencies.file ${depFile} does not suit a ${language} resource`,
        path: ["dependencies", "file"],
        hint: language === "python" ? "Use requirements.txt or pyproject.toml." : "Use package.json.",
      });
    }
  }

  // Project mode: referenced files must exist.
  if (projectDir) {
    const mustExist: Array<[string | undefined, PathSegment[], string]> = [
      [asObj(m.runtime).entry as string | undefined, ["runtime", "entry"], "the entry module"],
      [m.instructions as string | undefined, ["instructions"], "the skill instructions"],
      [asObj(m.docs).readme as string | undefined, ["docs", "readme"], "the README"],
      [depFile, ["dependencies", "file"], "the dependency file"],
    ];
    for (const [rel, path, what] of mustExist) {
      if (typeof rel === "string" && !existsSync(join(projectDir, rel))) {
        issues.push({
          code: "file_not_found",
          message: `${describePath(path)} points to ${rel}, which does not exist`,
          path,
          hint: `Create ${what} at ${rel}, or fix the path (relative to the project root).`,
        });
      }
    }
    (asArr(asObj(m.worker).skills) as Array<Record<string, unknown>>).forEach((sk, i) => {
      const file = sk.instructions;
      if (typeof file === "string" && !existsSync(join(projectDir, "docs", file))) {
        issues.push({
          code: "file_not_found",
          message: `worker.skills[${i}].instructions points to docs/${file}, which does not exist`,
          path: ["worker", "skills", i, "instructions"],
          hint: `Create the bundled skill's instructions at docs/${file}.`,
        });
      }
    });
    if (m.docs === undefined && !existsSync(join(projectDir, "README.md"))) {
      issues.push({ severity: "warning", code: "readme_missing", message: "No README.md in the project", path: [], hint: "Add a README.md describing the resource." });
    }
    const testsDir = (asObj(m.tests).directory as string | undefined) ?? "tests";
    // Content (skills, policies, roles, voices, packaged Workers) has no code to test: its evals are its tests.
    const hasCode = m.runtime !== undefined || actions.length > 0;
    if (hasCode && !existsSync(join(projectDir, testsDir))) {
      issues.push({
        severity: "warning",
        code: "tests_missing",
        message: `No tests directory (${testsDir})`,
        path: m.tests === undefined ? [] : ["tests", "directory"],
        hint: "Add tests; `tapaworker create` templates include a starting set.",
      });
    }
  }

  // Examples must validate against the schemas (reported as warnings here; the test report fails on them).
  actions.forEach((a, i) => {
    const resolveSchema = (s: unknown): Obj | undefined =>
      typeof s === "string" ? schemaFiles[s] : s && typeof s === "object" && !Array.isArray(s) ? (s as Obj) : undefined;
    const input = resolveSchema(a.input_schema);
    const output = resolveSchema(a.output_schema);
    asArr(a.examples).forEach((ex, j) => {
      const e = asObj(ex);
      for (const [field, schema] of [["input", input], ["output", output]] as const) {
        if (!schema || !(field in e)) continue;
        const errs = validateAgainst(schema, e[field]);
        if (errs) {
          issues.push({
            severity: "warning",
            code: "example_invalid",
            message: `Example "${String(e.name)}" of action "${String(a.id)}": ${field} does not match ${field}_schema (${errs})`,
            path: ["actions", i, "examples", j, field],
            hint: `Fix the example or the schema; examples[].${field} must validate against ${field}_schema.`,
          });
        }
      }
    });
  });

  return issues;
}

/** Validate `value` against a JSON Schema; returns a short error string, or undefined when valid. */
export function validateAgainst(schema: Obj, value: unknown): string | undefined {
  try {
    const { $schema: _s, ...rest } = schema;
    const fn = jsonSchemaAjv().compile(rest);
    if (fn(value)) return undefined;
    return (fn.errors ?? [])
      .slice(0, 3)
      .map((e) => `${e.instancePath || "(root)"} ${e.message ?? "is invalid"}`)
      .join("; ");
  } catch (err) {
    return `schema error: ${(err as Error).message}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Entry points

function finalize(raw: RawIssue[], source: ParsedSource | undefined, file: string): { errors: ManifestIssue[]; warnings: ManifestIssue[] } {
  const errors: ManifestIssue[] = [];
  const warnings: ManifestIssue[] = [];
  for (const r of raw) {
    const pos = r.line !== undefined ? { line: r.line, column: r.column ?? 1 } : r.file ? undefined : source?.locate(r.path, r.target);
    const issue: ManifestIssue = {
      severity: r.severity ?? "error",
      code: r.code,
      message: r.message,
      path: pathToPointer(r.path),
      file: r.file ?? file,
      ...(pos ? { line: pos.line, column: pos.column } : {}),
      ...(r.hint ? { hint: r.hint } : {}),
    };
    (issue.severity === "error" ? errors : warnings).push(issue);
  }
  const order = (a: ManifestIssue, b: ManifestIssue) => (a.file === b.file ? (a.line ?? 0) - (b.line ?? 0) : a.file < b.file ? -1 : 1);
  return { errors: errors.sort(order), warnings: warnings.sort(order) };
}

/** Validate an already-parsed manifest value (e.g. from JSON), or a ParsedSource for positions. */
export function validateManifest(input: unknown, options: ValidateOptions = {}): ValidationResult {
  const file = options.file ?? MANIFEST_FILENAME;
  const source = isParsedSource(input) ? input : undefined;
  const value = source ? source.value : input;
  const schemaFiles: Record<string, Obj> = {};
  const result = (raw: RawIssue[]): ValidationResult => {
    const { errors, warnings } = finalize(raw, source, file);
    return {
      valid: errors.length === 0,
      errors,
      warnings,
      manifest: value && typeof value === "object" ? (value as ResourceManifest) : undefined,
      schemaFiles,
      source,
    };
  };

  if (source && source.syntaxErrors.length > 0) {
    const { errors } = finalize([], source, file);
    return {
      valid: false,
      errors: [
        ...errors,
        ...source.syntaxErrors.map((e) => ({
          severity: "error" as const,
          code: "yaml_syntax",
          message: `YAML syntax error: ${e.message}`,
          path: "",
          file,
          line: e.line,
          column: e.column,
          hint: "Check indentation (spaces, not tabs) and quoting around values containing ':' or '#'.",
        })),
      ],
      warnings: [],
      manifest: undefined,
      schemaFiles,
      source,
    };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return result([{ code: "schema_violation", message: "The manifest must be a YAML mapping (key: value pairs)", path: [], hint: "Start from `tapaworker create`, or see spec/SPEC.md section 2." }]);
  }
  const m = value as Obj;

  // 0. schema_version gate.
  const sv = m.schema_version;
  if (typeof sv !== "string" || !(SUPPORTED_SCHEMA_VERSIONS as readonly string[]).includes(sv)) {
    return result([
      {
        code: "unsupported_schema_version",
        message:
          sv === undefined
            ? "schema_version is missing"
            : typeof sv !== "string"
              ? `schema_version must be a string (got ${typeName(sv)})`
              : `schema_version "${sv}" is not supported by this validator (supported: ${SUPPORTED_SCHEMA_VERSIONS.join(", ")})`,
        path: sv === undefined ? [] : ["schema_version"],
        hint:
          typeof sv === "number"
            ? 'Quote it so YAML keeps it a string: schema_version: "1.0"'
            : 'Add schema_version: "1.0" as the first line, or upgrade @tapaworker/cli for a newer format.',
      },
    ]);
  }

  // 1. JSON Schema.
  const validate = getManifestValidator();
  if (!validate(structuredClone(m))) return result(convertSchemaErrors(validate.errors ?? [], m));

  // 2. Semantic rules.
  return result(semanticIssues(m, options.projectDir, schemaFiles));
}

function isParsedSource(v: unknown): v is ParsedSource {
  return !!v && typeof v === "object" && typeof (v as ParsedSource).locate === "function" && "syntaxErrors" in (v as object);
}

/** Validate manifest text (YAML or JSON). */
export function validateManifestText(text: string, options: ValidateOptions = {}): ValidationResult {
  return validateManifest(parseSource(text, options.file ?? MANIFEST_FILENAME), options);
}

/**
 * Validate a manifest file. `project` (default true) also checks referenced files relative to the manifest's
 * directory. Issue `file` fields are relative to the current directory when possible.
 */
export function validateManifestFile(path: string, options: { project?: boolean; cwd?: string } = {}): ValidationResult {
  const full = resolve(options.cwd ?? process.cwd(), path);
  const text = readFileSync(full, "utf8");
  const rel = relative(options.cwd ?? process.cwd(), full);
  const display = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : full;
  const projectDir = resolve(full, "..");
  const res = validateManifestText(text, { file: display, ...(options.project !== false ? { projectDir } : {}) });
  // Schema files are reported relative to the project; show them relative to cwd as well.
  for (const issue of [...res.errors, ...res.warnings]) {
    if (issue.file !== display && !isAbsolute(issue.file)) {
      const p = relative(options.cwd ?? process.cwd(), join(projectDir, issue.file));
      issue.file = p && !p.startsWith("..") ? p : join(projectDir, issue.file);
    }
  }
  return res;
}
