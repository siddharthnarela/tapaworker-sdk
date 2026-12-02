/**
 * `Resource.create({...})`: define a resource's actions with full type inference, and run them
 * under the tapaworker.invoke/1 protocol.
 */
import { performance } from "node:perf_hooks";
import type { CalendarClient, CrmClient, EmailClient, KnowledgeClient, PlatformServices, ResourceInvoker } from "./capabilities.js";
import { createContext, type Context, type FetchLike } from "./context.js";
import { runWorkflow } from "./workflow.js";
import { ERROR_CODES, TapaworkerError, isTapaworkerError, normalizeError, type ErrorBody } from "./errors.js";
import type { RuntimeActionManifest, RuntimeManifest } from "./manifest-types.js";
import { missingPermissions } from "./permissions.js";
import {
  DESCRIBE_PROTOCOL,
  INVOKE_PROTOCOL,
  type DescribedAction,
  type InvocationContextWire,
  type InvokeRequest,
  type InvokeResponse,
  type LogEntry,
} from "./protocol.js";
import { Redactor } from "./redact.js";
import {
  formatIssues,
  parseWithSchema,
  toJsonSchema,
  type InferParsed,
  type InferRaw,
  type JsonSchemaObject,
  type SchemaLike,
} from "./schema.js";
import { SDK_NAME, SDK_VERSION } from "./version.js";

/** Permission names from spec/permissions.yaml (any string is accepted for forward compatibility). */
export type Permission =
  | "internet.read"
  | "internet.write"
  | "knowledge.read"
  | "knowledge.write"
  | "crm.read"
  | "crm.write"
  | "email.send"
  | "calendar.read"
  | "calendar.write"
  | "files.read"
  | "files.write"
  | "sheets.read"
  | "sheets.write"
  | "messaging.send"
  | "payments.read"
  | "database.read"
  | "database.write"
  | "workspace.read"
  | (string & {});

type MaybePromise<T> = T | Promise<T>;

export interface ActionDefinition<I = unknown, O = unknown> {
  /** Human-readable name (the manifest's `name` is canonical). */
  name?: string;
  /** What the action does and when a Worker should call it. */
  description: string;
  /** Input schema: a zod schema (recommended) or a JSON Schema object. */
  input?: I;
  /** Output schema: a zod schema (recommended) or a JSON Schema object. */
  output?: O;
  /** Permissions this action needs; must match the manifest. */
  permissions?: readonly Permission[];
  /** Per-action timeout. The manifest's timeout_seconds wins when both are set. */
  timeoutSeconds?: number;
  execute(input: InferParsed<I>, ctx: Context): MaybePromise<InferRaw<O>>;
}

/**
 * Per-action inference: `I` is reverse-mapped from each action (its `input`), `O` from each `output`. The
 * constraints are `unknown`-tolerant so an action without a schema infers `unknown` instead of breaking
 * inference for the others; `execute` is then contextually typed from both.
 */
export interface ResourceDefinition<I extends Record<string, unknown>, O extends Record<string, unknown>> {
  /** Optional: the resource id. The manifest is canonical; a mismatch is reported by `tapaworker validate`. */
  id?: string;
  actions: { [K in keyof I]: ActionDefinition<I[K], K extends keyof O ? O[K] : undefined> } & { [K in keyof O]: { output?: O[K] } };
}

export interface InvokeOptions {
  /** Resolved manifest (schemas inlined). Without it only the code's own declarations are enforced. */
  manifest?: RuntimeManifest;
  /** Underlying fetch used by ctx.fetch after policy checks (tests pass a fake). */
  fetch?: FetchLike;
  knowledge?: KnowledgeClient;
  /** Invoker for other registry resources (workflow steps, ctx.resources.invoke). */
  resources?: ResourceInvoker;
  /** ctx.crm (the platform gateway on the platform; mocks or fakes locally). */
  crm?: CrmClient;
  /** ctx.email. */
  email?: EmailClient;
  /** ctx.calendar. */
  calendar?: CalendarClient;
  /**
   * All platform services at once (for example `createGatewayServices(...)`); individual options above win.
   */
  services?: PlatformServices;
  /** Mirror log entries to stderr as JSON lines. */
  echoLogs?: boolean;
}

interface NormalizedAction {
  id: string;
  name: string | undefined;
  description: string;
  input: SchemaLike | undefined;
  output: SchemaLike | undefined;
  permissions: string[];
  timeoutSeconds: number | undefined;
  execute: (input: unknown, ctx: Context) => unknown;
}

const RESOURCE_BRAND = Symbol.for("tapaworker.resource");
const DEFAULT_TIMEOUT_SECONDS = 30;
const MAX_TIMEOUT_SECONDS = 300;

/** Input type of action `K` of a resource. */
export type ActionInput<R, K extends string> = R extends Resource<infer I, infer _O> ? (K extends keyof I ? InferRaw<I[K]> : never) : never;
/** Output type of action `K` of a resource. */
export type ActionOutput<R, K extends string> = R extends Resource<infer _I, infer O> ? (K extends keyof O ? InferParsed<O[K]> : unknown) : never;

export class Resource<I extends Record<string, unknown> = Record<string, unknown>, O extends Record<string, unknown> = Record<string, unknown>> {
  readonly [RESOURCE_BRAND] = true;
  /** Type-only: carries the inferred input/output schemas for ActionInput/ActionOutput. Never set. */
  declare readonly __schemas?: { input: I; output: O };
  readonly id: string | undefined;
  readonly sdk = { language: "typescript" as const, name: SDK_NAME, version: SDK_VERSION };
  private readonly actionMap: Map<string, NormalizedAction>;

  private constructor(id: string | undefined, actions: Map<string, NormalizedAction>) {
    this.id = id;
    this.actionMap = actions;
  }

  /**
   * Define a resource. Each action's `execute(input, ctx)` gets `input` typed from its `input` schema and must
   * return a value matching its `output` schema.
   */
  static create<I extends Record<string, unknown>, O extends Record<string, unknown>>(definition: ResourceDefinition<I, O>): Resource<I, O> {
    if (!definition || typeof definition !== "object" || !definition.actions || typeof definition.actions !== "object") {
      throw new TypeError("Resource.create() needs { actions: { <action_id>: { description, input, output, execute } } }");
    }
    const map = new Map<string, NormalizedAction>();
    for (const [id, raw] of Object.entries(definition.actions as Record<string, ActionDefinition<SchemaLike | undefined, SchemaLike | undefined>>)) {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(id)) {
        throw new TypeError(`Action id "${id}" must be snake_case: lowercase letters, digits and _, starting with a letter`);
      }
      if (!raw || typeof raw.execute !== "function") throw new TypeError(`Action "${id}" needs an execute(input, ctx) function`);
      if (typeof raw.description !== "string" || raw.description.trim() === "") {
        throw new TypeError(`Action "${id}" needs a description`);
      }
      if (raw.timeoutSeconds !== undefined && !(raw.timeoutSeconds >= 1 && raw.timeoutSeconds <= MAX_TIMEOUT_SECONDS)) {
        throw new TypeError(`Action "${id}": timeoutSeconds must be between 1 and ${MAX_TIMEOUT_SECONDS}`);
      }
      map.set(id, {
        id,
        name: raw.name,
        description: raw.description,
        input: raw.input,
        output: raw.output,
        permissions: [...(raw.permissions ?? [])],
        timeoutSeconds: raw.timeoutSeconds,
        execute: raw.execute as (input: unknown, ctx: Context) => unknown,
      });
    }
    return new Resource<I, O>(definition.id, map);
  }

  /** Action ids registered in code. */
  get actionIds(): string[] {
    return [...this.actionMap.keys()];
  }

  /** What the code registers, with JSON Schemas generated from zod. Used by describe and conformance. */
  describe(): DescribedAction[] {
    return [...this.actionMap.values()].map((a) => {
      const d: DescribedAction = { id: a.id, description: a.description, permissions: a.permissions };
      const input = toJsonSchema(a.input, "input");
      const output = toJsonSchema(a.output, "output");
      if (input) d.input_schema = input;
      if (output) d.output_schema = output;
      return d;
    });
  }

  /**
   * Handle one tapaworker.invoke/1 request, following SPEC.md section 3.1 step by step.
   * Never throws: every failure becomes an error response.
   */
  async invoke(request: unknown, options: InvokeOptions = {}): Promise<InvokeResponse> {
    const started = performance.now();
    const logs: LogEntry[] = [];
    const usage: Record<string, number> = {};
    const req = request as Partial<InvokeRequest> | null;
    const invocationId =
      req && typeof req === "object" && typeof req.invocation_id === "string" && req.invocation_id !== "" ? req.invocation_id : "unknown";
    let redactor = new Redactor([]);

    const finish = (result: { output: unknown } | { error: ErrorBody }): InvokeResponse => {
      const res: InvokeResponse = {
        protocol: INVOKE_PROTOCOL,
        invocation_id: invocationId,
        status: "error" in result ? "error" : "ok",
        logs,
        metrics: { duration_ms: Math.max(0, Math.round((performance.now() - started) * 1000) / 1000) },
      };
      if ("error" in result) {
        const e = result.error;
        res.error = { code: e.code, message: redactor.text(e.message), retryable: e.retryable };
        if (e.details !== undefined) res.error.details = redactor.value(e.details) as Record<string, unknown>;
      } else {
        res.output = redactor.value(result.output, 0, Infinity);
      }
      if (Object.keys(usage).length > 0) res.usage = { ...usage };
      return res;
    };
    const fail = (code: ErrorBody["code"], message: string, details?: Record<string, unknown>) =>
      finish({ error: normalizeError(new TapaworkerError(code, message, details ? { details } : {})) });

    // 1-2. Request shape (the JSON itself was parsed by the runner).
    const shapeProblem = checkRequestShape(req);
    if (shapeProblem) return fail("INVALID_INPUT", `Invalid request: ${shapeProblem}`);
    const r = req as InvokeRequest;
    const secrets = (r.secrets ?? {}) as Record<string, string>;
    redactor = new Redactor(Object.values(secrets));
    const env = r.context.env;
    const manifest = options.manifest;

    // 3. Resource id must match the manifest (a version mismatch is only a warning).
    const expectedId = manifest?.id ?? this.id;
    if (expectedId !== undefined && r.resource.id !== expectedId) {
      return fail("NOT_FOUND", `This runner serves resource "${expectedId}", not "${r.resource.id}"`, {
        resource: r.resource.id,
      });
    }
    if (manifest?.version !== undefined && r.resource.version !== manifest.version) {
      logs.push({
        level: "warn",
        message: `Request is for version ${r.resource.version} but this is version ${manifest.version}`,
        at: new Date().toISOString(),
      });
    }

    // 4. The action must exist in the manifest and have a handler (a workflow's run is handled by its steps).
    const mAction: RuntimeActionManifest | undefined = manifest?.actions?.find((a) => a.id === r.action);
    const isWorkflowRun = manifest?.type === "workflow" && r.action === "run" && Array.isArray(manifest.steps);
    const action = this.actionMap.get(r.action);
    if ((manifest && !mAction) || (!action && !isWorkflowRun)) {
      const known = manifest?.actions?.map((a) => a.id) ?? this.actionIds;
      return fail("NOT_FOUND", `Unknown action "${r.action}". Available actions: ${known.join(", ") || "(none)"}`, {
        action: r.action,
      });
    }

    // 5. Permissions: everything the action needs must be granted.
    const needed = mAction?.permissions ?? action?.permissions ?? [];
    const missing = missingPermissions(needed, r.context.permissions);
    if (missing.length > 0) {
      return fail("PERMISSION_DENIED", `Action "${r.action}" needs permissions that were not granted: ${missing.join(", ")}`, {
        missing,
        reason: "permission_not_granted",
      });
    }

    // 6. Required configuration (config for plain keys, secrets for secret keys; "" counts as missing).
    const config: Record<string, unknown> = { ...(r.config ?? {}) };
    const missingConfig: string[] = [];
    for (const entry of manifest?.configuration?.required ?? []) {
      if (!(entry.secret ? isPresent(secrets[entry.key]) : isPresent(config[entry.key]))) missingConfig.push(entry.key);
    }
    if (missingConfig.length > 0) {
      return fail("CONFIG_MISSING", `Missing required configuration: ${missingConfig.join(", ")}`, { keys: missingConfig });
    }
    for (const entry of manifest?.configuration?.optional ?? []) {
      if (!entry.secret && entry.default !== undefined && !isPresent(config[entry.key])) config[entry.key] = entry.default;
    }

    // 7. Input validation (the code's schema; the manifest's when the code has none).
    const inputSchema = action?.input ?? (asSchemaObject(mAction?.input_schema) as SchemaLike | undefined);
    const parsedInput = parseWithSchema(inputSchema, r.input);
    if (!parsedInput.ok) {
      return fail("INVALID_INPUT", `Invalid input for "${r.action}": ${formatIssues(parsedInput.issues)}`, {
        errors: parsedInput.issues,
      });
    }
    if (manifest?.type === "knowledge_processor" && r.action === "process") {
      const mime = (parsedInput.value as { document?: { mime_type?: unknown } } | null)?.document?.mime_type;
      if (typeof mime !== "string" || !mimeAccepted(mime, manifest.accepts ?? [])) {
        return fail("INVALID_INPUT", `This processor does not accept documents of type ${String(mime)}`, {
          errors: [{ path: "/document/mime_type", message: `must match one of ${JSON.stringify(manifest.accepts ?? [])}` }],
        });
      }
    }

    // 8. Deadline.
    const timeoutSeconds = Math.min(
      mAction?.timeout_seconds ?? action?.timeoutSeconds ?? manifest?.execution?.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS,
      MAX_TIMEOUT_SECONDS,
    );
    const now = Date.now();
    if (r.context.deadline_ms <= now) return fail("TIMEOUT", "The request deadline had already passed before the action started");
    const deadlineMs = Math.min(now + timeoutSeconds * 1000, r.context.deadline_ms);
    const remaining = deadlineMs - now;

    const controller = new AbortController();
    const ctx = createContext({
      invocationId,
      action: r.action,
      wire: r.context,
      actionPermissions: needed,
      networkAllow: manifest?.network?.allow ?? [],
      config,
      secrets,
      deadline: new Date(deadlineMs),
      signal: controller.signal,
      redactor,
      logs,
      echoLogs: options.echoLogs ?? false,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...pickServices(options),
      ...(Array.isArray(manifest?.dependencies?.resources) ? { dependencies: manifest.dependencies.resources } : {}),
      usage,
    });

    // 9. Run the handler under the deadline.
    const run = (): Promise<unknown> => {
      if (isWorkflowRun && manifest) return this.runSteps(manifest, parsedInput.value, config, ctx, r.context.permissions, controller.signal);
      return Promise.resolve().then(() => (action as NormalizedAction).execute(parsedInput.value, ctx));
    };
    let timer: NodeJS.Timeout | undefined;
    let output: unknown;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new TapaworkerError("TIMEOUT", `Action "${r.action}" did not finish within ${Math.round(remaining)} ms`);
          controller.abort(err);
          reject(err);
        }, remaining);
      });
      output = await Promise.race([run(), timeout]);
    } catch (err) {
      const body = normalizeError(err);
      if (body.code === "INTERNAL" && !isTapaworkerError(err)) {
        const type = err instanceof Error ? err.name : typeof err;
        const message = err instanceof Error ? err.message : String(err);
        ctx.logger.error("Unhandled error in action", { type, message });
        if (env === "local") body.details = { type, message };
      }
      return finish({ error: body });
    } finally {
      if (timer) clearTimeout(timer);
    }

    // 10. Output validation.
    const outputSchema = action?.output ?? (asSchemaObject(mAction?.output_schema) as SchemaLike | undefined);
    const parsedOutput = parseWithSchema(outputSchema, output === undefined ? null : output);
    if (!parsedOutput.ok) {
      return fail(
        "INVALID_OUTPUT",
        `Action "${r.action}" returned output that does not match its output schema: ${formatIssues(parsedOutput.issues)}`,
        { errors: parsedOutput.issues },
      );
    }
    let json: unknown;
    try {
      json = parsedOutput.value === undefined ? null : JSON.parse(JSON.stringify(parsedOutput.value));
    } catch {
      return fail("INVALID_OUTPUT", `Action "${r.action}" returned output that is not JSON-serialisable`);
    }
    return finish({ output: json });
  }

  /** Run one local action in process for a workflow step (permissions and schemas still apply). */
  private async runLocalStep(
    manifest: RuntimeManifest,
    actionId: string,
    input: unknown,
    ctx: Context,
    granted: string[],
  ): Promise<unknown> {
    const handler = this.actionMap.get(actionId);
    const m = manifest.actions?.find((a) => a.id === actionId);
    if (!handler || !m) throw new TapaworkerError("NOT_FOUND", `Workflow step uses unknown action "${actionId}"`);
    const missing = missingPermissions(m.permissions ?? handler.permissions, granted);
    if (missing.length > 0) {
      throw new TapaworkerError("PERMISSION_DENIED", `Action "${actionId}" needs permissions that were not granted: ${missing.join(", ")}`, {
        details: { missing },
      });
    }
    const parsed = parseWithSchema(handler.input ?? (asSchemaObject(m.input_schema) as SchemaLike | undefined), input);
    if (!parsed.ok) {
      throw new TapaworkerError("INVALID_INPUT", `Invalid input for step action "${actionId}": ${formatIssues(parsed.issues)}`, {
        details: { errors: parsed.issues },
      });
    }
    const out = await handler.execute(parsed.value, ctx);
    const checked = parseWithSchema(handler.output ?? (asSchemaObject(m.output_schema) as SchemaLike | undefined), out ?? null);
    if (!checked.ok) {
      throw new TapaworkerError("INVALID_OUTPUT", `Step action "${actionId}" returned invalid output: ${formatIssues(checked.issues)}`, {
        details: { errors: checked.issues },
      });
    }
    return checked.value;
  }

  private async runSteps(
    manifest: RuntimeManifest,
    input: unknown,
    config: Record<string, unknown>,
    ctx: Context,
    granted: string[],
    signal: AbortSignal,
  ): Promise<unknown> {
    const retries = manifest.execution?.retries ?? {};
    const { output } = await runWorkflow({
      steps: manifest.steps ?? [],
      input,
      config,
      retries: { max: retries.max ?? 0, backoff: retries.backoff ?? "exponential" },
      runLocal: (id, stepInput) => this.runLocalStep(manifest, id, stepInput, ctx, granted),
      runRemote: (ref, action, stepInput) => ctx.resources.invoke(ref, action, stepInput),
      log: (message, fields) => ctx.logger.debug(message, fields),
      signal,
    });
    return output;
  }
}

function pickServices(options: InvokeOptions): PlatformServices {
  const out: PlatformServices = {};
  const knowledge = options.knowledge ?? options.services?.knowledge;
  const resources = options.resources ?? options.services?.resources;
  const crm = options.crm ?? options.services?.crm;
  const email = options.email ?? options.services?.email;
  const calendar = options.calendar ?? options.services?.calendar;
  if (knowledge) out.knowledge = knowledge;
  if (resources) out.resources = resources;
  if (crm) out.crm = crm;
  if (email) out.email = email;
  if (calendar) out.calendar = calendar;
  return out;
}

function isPresent(v: unknown): boolean {
  return v !== undefined && v !== null && v !== "";
}

function asSchemaObject(v: unknown): JsonSchemaObject | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonSchemaObject) : undefined;
}

/** "text/*" matches any text type; matching ignores parameters such as "; charset=utf-8". */
export function mimeAccepted(mime: string, accepts: readonly string[]): boolean {
  const m = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return accepts.some((a) => {
    const p = a.toLowerCase();
    return p.endsWith("/*") ? m.startsWith(p.slice(0, -1)) : m === p;
  });
}

const ENVS = new Set(["local", "staging", "prod"]);
const nonEmpty = (v: unknown) => typeof v === "string" && v.length > 0;
const nullableString = (v: unknown) => v === undefined || v === null || typeof v === "string";

/** Hand-written check equivalent to spec/invoke-request.schema.json (the bundle must not read spec files). */
export function checkRequestShape(req: Partial<InvokeRequest> | null): string | undefined {
  if (!req || typeof req !== "object" || Array.isArray(req)) return "the request must be a JSON object";
  if (req.protocol !== INVOKE_PROTOCOL) return `protocol must be "${INVOKE_PROTOCOL}" (got ${JSON.stringify(req.protocol ?? null)})`;
  if (!nonEmpty(req.invocation_id) || (req.invocation_id as string).length > 128) return "invocation_id must be a string of 1-128 characters";
  const res = req.resource as { id?: unknown; version?: unknown } | undefined;
  if (!res || typeof res !== "object" || Array.isArray(res)) return "resource {id, version} is required";
  if (typeof res.id !== "string" || !/^[a-z][a-z0-9-]{2,62}$/.test(res.id)) return "resource.id must be a valid resource id";
  if (!nonEmpty(res.version)) return "resource.version is required";
  if (!nonEmpty(req.action) || (req.action as string).length > 64) return "action must be a string of 1-64 characters";
  if (!("input" in req)) return "input is required";
  const c = req.context as Partial<InvocationContextWire> | undefined;
  if (!c || typeof c !== "object" || Array.isArray(c)) return "context is required";
  if (!nonEmpty(c.workspace_id)) return "context.workspace_id is required";
  if (!nonEmpty(c.worker_id)) return "context.worker_id is required";
  for (const k of ["department_id", "unit_id", "task_id", "call_id", "objective_id"] as const) {
    if (!nullableString(c[k])) return `context.${k} must be a string or null`;
  }
  if (!Array.isArray(c.permissions) || c.permissions.some((p) => typeof p !== "string")) return "context.permissions must be an array of strings";
  if (new Set(c.permissions).size !== c.permissions.length) return "context.permissions must not contain duplicates";
  if (typeof c.locale !== "string" || c.locale.length < 2) return "context.locale is required (e.g. en-IN)";
  if (!nonEmpty(c.timezone)) return "context.timezone is required (e.g. Asia/Kolkata)";
  if (typeof c.deadline_ms !== "number" || !Number.isInteger(c.deadline_ms) || c.deadline_ms < 0) {
    return "context.deadline_ms must be a non-negative integer (Unix epoch milliseconds)";
  }
  if (!nonEmpty(c.trace_id)) return "context.trace_id is required";
  if (!ENVS.has(c.env as string)) return 'context.env must be "local", "staging" or "prod"';
  if (req.config !== undefined && (typeof req.config !== "object" || req.config === null || Array.isArray(req.config))) {
    return "config must be an object";
  }
  if (req.secrets !== undefined) {
    if (typeof req.secrets !== "object" || req.secrets === null || Array.isArray(req.secrets)) return "secrets must be an object";
    if (Object.values(req.secrets).some((v) => typeof v !== "string")) return "secret values must be strings";
  }
  return undefined;
}

/** Duck-typed: true for a Resource created by any copy of this SDK (a bundle carries its own copy). */
export function isResource(value: unknown): value is Resource {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<symbol, unknown>)[RESOURCE_BRAND] === true &&
    typeof (value as { invoke?: unknown }).invoke === "function" &&
    typeof (value as { describe?: unknown }).describe === "function"
  );
}

export { DESCRIBE_PROTOCOL, INVOKE_PROTOCOL, ERROR_CODES };
