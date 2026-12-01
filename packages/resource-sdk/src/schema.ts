/**
 * Schema helpers: an action's input/output can be a zod schema (recommended, gives full type inference)
 * or a raw JSON Schema (draft 2020-12), optionally typed with `jsonSchema<T>()`.
 */
import { z } from "zod";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv";

export type JsonSchemaObject = { [key: string]: unknown };

const JSON_SCHEMA_BRAND = Symbol.for("tapaworker.jsonSchema");

/** A raw JSON Schema carrying a TypeScript type for inference. Create it with `jsonSchema<T>(schema)`. */
export interface TypedJsonSchema<T> {
  readonly [JSON_SCHEMA_BRAND]: true;
  readonly schema: JsonSchemaObject;
  /** Phantom field for type inference; never set at runtime. */
  readonly __type?: T;
}

export function jsonSchema<T = unknown>(schema: JsonSchemaObject): TypedJsonSchema<T> {
  return { [JSON_SCHEMA_BRAND]: true, schema } as TypedJsonSchema<T>;
}

/** Anything accepted as an action's `input` or `output`. */
export type SchemaLike = z.ZodType | TypedJsonSchema<unknown> | JsonSchemaObject;

/** The value an action receives (after defaults/coercion are applied). */
export type InferParsed<S> = S extends z.ZodType
  ? z.output<S>
  : S extends TypedJsonSchema<infer T>
    ? T
    : unknown;

/** The value an action may return (before the output schema is applied). */
export type InferRaw<S> = S extends z.ZodType
  ? z.input<S>
  : S extends TypedJsonSchema<infer T>
    ? T
    : unknown;

export function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function" &&
    ("_zod" in value || "_def" in value)
  );
}

export function isTypedJsonSchema(value: unknown): value is TypedJsonSchema<unknown> {
  return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[JSON_SCHEMA_BRAND] === true;
}

/** Convert a schema to JSON Schema 2020-12. `io: "input"` describes what callers may send (defaults optional). */
export function toJsonSchema(schema: SchemaLike | undefined, io: "input" | "output"): JsonSchemaObject | undefined {
  if (schema === undefined) return undefined;
  if (isZodSchema(schema)) {
    try {
      return z.toJSONSchema(schema as z.ZodType, { io, target: "draft-2020-12", unrepresentable: "any" }) as JsonSchemaObject;
    } catch (err) {
      throw new TypeError(
        `Could not convert a zod schema to JSON Schema (${(err as Error).message}). ` +
          `Import { z } from "@tapaworker/resource-sdk" so the SDK and your code share one zod copy.`,
        { cause: err },
      );
    }
  }
  if (isTypedJsonSchema(schema)) return schema.schema;
  return schema;
}

export interface SchemaIssue {
  /** JSON Pointer to the offending value, "" for the root. */
  path: string;
  message: string;
}

export type ParseResult = { ok: true; value: unknown } | { ok: false; issues: SchemaIssue[] };

let ajvInstance: Ajv2020 | undefined;
function ajv(): Ajv2020 {
  if (!ajvInstance) {
    // Same semantics as every SDK (SPEC 3.1): annotations only, so no `format` assertions and no default injection.
    ajvInstance = new Ajv2020({ allErrors: true, strict: false, validateSchema: false, validateFormats: false });
  }
  return ajvInstance;
}

const compiled = new WeakMap<object, ValidateFunction>();
export function compileJsonSchema(schema: JsonSchemaObject): ValidateFunction {
  let fn = compiled.get(schema);
  if (!fn) {
    const { $schema: _ignored, ...rest } = schema;
    fn = ajv().compile(rest);
    compiled.set(schema, fn);
  }
  return fn;
}

function pointer(path: ReadonlyArray<PropertyKey>): string {
  return path.map((p) => "/" + String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("");
}

export function ajvIssues(errs: ErrorObject[] | null | undefined): SchemaIssue[] {
  return (errs ?? []).map((e) => {
    let path = e.instancePath;
    let message = e.message ?? "is invalid";
    if (e.keyword === "required") {
      const missing = (e.params as { missingProperty?: string }).missingProperty;
      path = `${path}/${missing}`;
      message = "is required";
    } else if (e.keyword === "additionalProperties") {
      const extra = (e.params as { additionalProperty?: string }).additionalProperty;
      path = `${path}/${extra}`;
      message = "is not allowed (unknown property)";
    } else if (e.keyword === "enum") {
      message = `must be one of ${JSON.stringify((e.params as { allowedValues?: unknown[] }).allowedValues)}`;
    }
    return { path, message };
  });
}

/** Validate (and, for zod, transform) a value. Never throws. */
export function parseWithSchema(schema: SchemaLike | undefined, value: unknown): ParseResult {
  if (schema === undefined) return { ok: true, value };
  if (isZodSchema(schema)) {
    const res = (schema as z.ZodType).safeParse(value);
    if (res.success) return { ok: true, value: res.data };
    return {
      ok: false,
      issues: res.error.issues.map((i) => ({ path: pointer(i.path), message: i.message })),
    };
  }
  const js = isTypedJsonSchema(schema) ? schema.schema : schema;
  const fn = compileJsonSchema(js);
  if (fn(value)) return { ok: true, value };
  return { ok: false, issues: ajvIssues(fn.errors) };
}

export function formatIssues(issues: SchemaIssue[], limit = 5): string {
  const shown = issues.slice(0, limit).map((i) => `${i.path || "(root)"} ${i.message}`);
  const more = issues.length > limit ? ` (+${issues.length - limit} more)` : "";
  return shown.join("; ") + more;
}
