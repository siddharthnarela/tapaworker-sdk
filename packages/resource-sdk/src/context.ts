/**
 * The context passed to every action (SPEC.md section 3.3): who is calling, what is granted, config, secrets,
 * a structured logger, a policy-enforcing fetch, the knowledge interface and resource invocation for workflows.
 */
import { TapaworkerError, errorFromStatus, isTapaworkerError } from "./errors.js";
import type { InvocationContextWire, LogEntry, LogLevel } from "./protocol.js";
import { expandPermissions } from "./permissions.js";
import { Redactor } from "./redact.js";

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface ConfigReader {
  /** A non-secret configuration value (manifest defaults applied), or `fallback` when absent. */
  get<T = unknown>(key: string): T | undefined;
  get<T = unknown>(key: string, fallback: T): T;
  /** Like `get`, but throws CONFIG_MISSING when absent. */
  require<T = unknown>(key: string): T;
  has(key: string): boolean;
}

export interface SecretReader {
  /** A secret value. Secrets are redacted from logs, errors and output automatically. */
  get(key: string): string | undefined;
  /** Like `get`, but throws CONFIG_MISSING when absent. */
  require(key: string): string;
  has(key: string): boolean;
}

export interface KnowledgeHit {
  id: string;
  text: string;
  score: number;
  title?: string;
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface KnowledgeSearchOptions {
  limit?: number;
  filters?: Record<string, unknown>;
}

/** Implemented by the platform (and by local stubs in dev and tests). */
export interface KnowledgeClient {
  search(query: string, options: KnowledgeSearchOptions): Promise<KnowledgeHit[]>;
}

/** Reference to another registry resource: "crm-lookup@^1.2.0" or { id, version }. */
export type ResourceRef = string | { id: string; version?: string };

/** Implemented by the platform (and by mocks in tests): invoke another resource's action. */
export interface ResourceInvoker {
  invoke(ref: ResourceRef, action: string, input: unknown, ctx: { invocationId: string; traceId: string | undefined }): Promise<unknown>;
}

export interface FetchInit extends RequestInit {
  /**
   * Throw the matching TapaworkerError for HTTP errors (401/403 UNAUTHORIZED, 404 NOT_FOUND,
   * 429 RATE_LIMITED, 5xx UPSTREAM_ERROR). Default true; set false to inspect the response yourself.
   */
  raiseForStatus?: boolean;
}

export interface Context {
  readonly invocationId: string;
  /** The action being run. */
  readonly action: string;
  readonly workspaceId: string;
  readonly departmentId: string | undefined;
  readonly workerId: string;
  readonly unitId: string | undefined;
  readonly taskId: string | undefined;
  readonly callId: string | undefined;
  readonly objectiveId: string | undefined;
  readonly locale: string;
  readonly timezone: string;
  readonly traceId: string | undefined;
  /** "local", "staging" or "prod". */
  readonly env: string;
  /** Permissions the workspace granted (implied ones expanded). */
  readonly permissions: ReadonlySet<string>;
  /** When the action must finish (the earlier of its timeout and the request deadline). */
  readonly deadline: Date;
  /** Milliseconds left before the deadline (never negative). */
  remainingMs(): number;
  /** Aborted when the deadline passes; pass it to long-running work. */
  readonly signal: AbortSignal;
  readonly config: ConfigReader;
  readonly secrets: SecretReader;
  readonly logger: Logger;
  /**
   * `fetch` restricted to `network.allow` and the action's internet.* permissions. Adds the
   * x-tapaworker-trace-id header, counts usage.external_calls and maps HTTP errors (see FetchInit).
   */
  fetch(input: string | URL, init?: FetchInit): Promise<Response>;
  readonly knowledge: {
    /** Search the workspace knowledge base (needs knowledge.read). */
    search(query: string, options?: number | KnowledgeSearchOptions): Promise<KnowledgeHit[]>;
  };
  readonly resources: {
    /** Invoke another registry resource's action (workflows; declare it in dependencies.resources). */
    invoke<T = unknown>(ref: ResourceRef, action: string, input: unknown): Promise<T>;
  };
  /** Add to the response's `usage` (e.g. { cost_usd: 0.002 }). */
  recordUsage(usage: Record<string, number>): void;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ContextInit {
  invocationId: string;
  action: string;
  wire: InvocationContextWire;
  /** Permissions the action declared; ctx.fetch and ctx.knowledge may only use these (and only if granted). */
  actionPermissions: Iterable<string>;
  networkAllow: readonly string[];
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  deadline: Date;
  signal: AbortSignal;
  redactor: Redactor;
  logs: LogEntry[];
  /** Mirror log entries to stderr as JSON lines (the runner does; in-process tests usually do not). */
  echoLogs?: boolean;
  fetch?: FetchLike;
  knowledge?: KnowledgeClient;
  resources?: ResourceInvoker;
  usage: Record<string, number>;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAX_REDIRECTS = 5;
const MAX_LOG_ENTRIES = 500;
const MAX_LOG_MESSAGE = 4000;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True if `host` matches an allow entry: exact host, or "*.example.com" (any subdomain depth, not the apex). */
export function hostAllowed(host: string, allow: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allow.some((entry) => {
    const e = entry.toLowerCase();
    if (e.startsWith("*.")) {
      const base = e.slice(1); // ".example.com"
      return h.endsWith(base) && h.length > base.length;
    }
    return h === e;
  });
}

export function createLogger(redactor: Redactor, sink: LogEntry[], echo: boolean): Logger {
  const write = (level: LogLevel, message: unknown, fields?: Record<string, unknown>): void => {
    const entry: LogEntry = {
      level,
      message: redactor.text(String(message)).slice(0, MAX_LOG_MESSAGE),
      at: new Date().toISOString(),
    };
    if (fields !== undefined && fields !== null && typeof fields === "object") {
      entry.fields = redactor.value(fields) as Record<string, unknown>;
    }
    if (sink.length < MAX_LOG_ENTRIES) sink.push(entry);
    else if (sink.length === MAX_LOG_ENTRIES) {
      sink.push({ level: "warn", message: `Log limit (${MAX_LOG_ENTRIES}) reached; later entries dropped`, at: entry.at });
    }
    if (echo) process.stderr.write(JSON.stringify(entry) + "\n");
  };
  return {
    debug: (m, f) => write("debug", m, f),
    info: (m, f) => write("info", m, f),
    warn: (m, f) => write("warn", m, f),
    error: (m, f) => write("error", m, f),
  };
}

function permissionDenied(message: string, details?: Record<string, unknown>): TapaworkerError {
  return new TapaworkerError("PERMISSION_DENIED", message, details ? { details } : {});
}

export interface GuardedFetchOptions {
  allow: readonly string[];
  /** Permissions usable for this call (declared by the action and granted). */
  permissions: ReadonlySet<string>;
  env?: string;
  traceId?: string;
  signal?: AbortSignal;
  fetch?: FetchLike;
  logger?: Logger;
  onRequest?: () => void;
}

/** Build the policy-enforcing fetch (SPEC.md section 3.2). Exported for the testing package. */
export function createGuardedFetch(opts: GuardedFetchOptions): (input: string | URL, init?: FetchInit) => Promise<Response> {
  const base: FetchLike = opts.fetch ?? ((i, n) => globalThis.fetch(i, n));
  const check = (url: URL, method: string): void => {
    if (url.username || url.password) {
      throw permissionDenied("ctx.fetch refuses URLs with embedded credentials; send them in headers instead", { host: url.hostname });
    }
    const local = LOCAL_HOSTS.has(url.hostname);
    if (url.protocol === "http:") {
      if (!(local && opts.env === "local")) {
        throw permissionDenied(`ctx.fetch refuses plain http (${url.host}); use https`, { url: url.origin });
      }
    } else if (url.protocol !== "https:") {
      throw permissionDenied(`ctx.fetch only supports https URLs, not ${url.protocol}`, { scheme: url.protocol });
    }
    const needed = SAFE_METHODS.has(method) ? "internet.read" : "internet.write";
    if (!opts.permissions.has(needed)) {
      throw permissionDenied(
        `${method} ${url.hostname} needs the ${needed} permission. Declare it on the action (and the resource) in tapaworker.resource.yaml.`,
        { permission: needed, method },
      );
    }
    if (!(local && opts.env === "local") && !hostAllowed(url.hostname, opts.allow)) {
      throw permissionDenied(
        `Host ${url.hostname} is not in network.allow. Add it to network.allow in tapaworker.resource.yaml if the resource needs it.`,
        { host: url.hostname },
      );
    }
  };

  return async (input, init = {}) => {
    const { raiseForStatus = true, ...rest } = init;
    let url: URL;
    try {
      url = new URL(String(input));
    } catch {
      throw new TapaworkerError("INTERNAL", `ctx.fetch got an invalid URL`);
    }
    let method = (rest.method ?? "GET").toUpperCase();
    const signal = opts.signal && rest.signal ? AbortSignal.any([opts.signal, rest.signal]) : (rest.signal ?? opts.signal);
    const headers = new Headers(rest.headers);
    if (opts.traceId) headers.set("x-tapaworker-trace-id", opts.traceId);
    let current: RequestInit = { ...rest, method, headers, redirect: "manual", ...(signal ? { signal } : {}) };

    for (let hop = 0; ; hop++) {
      check(url, method);
      opts.onRequest?.();
      opts.logger?.debug("http request", { method, url: `${url.origin}${url.pathname}` });
      let res: Response;
      try {
        res = await base(url.toString(), current);
      } catch (err) {
        if (isTapaworkerError(err)) throw err;
        if (signal?.aborted || (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"))) {
          throw new TapaworkerError("TIMEOUT", `Request to ${url.hostname} was aborted (deadline reached)`);
        }
        throw new TapaworkerError("UPSTREAM_ERROR", `Could not connect to ${url.hostname}`, {
          details: { host: url.hostname, reason: err instanceof Error ? err.message : String(err) },
        });
      }
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location && rest.redirect !== "manual") {
        if (rest.redirect === "error") throw new TapaworkerError("UPSTREAM_ERROR", `Unexpected redirect from ${url.hostname}`);
        if (hop >= MAX_REDIRECTS) throw new TapaworkerError("UPSTREAM_ERROR", `Too many redirects from ${url.hostname}`);
        url = new URL(location, url);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
          method = "GET";
          const { body: _body, ...noBody } = current;
          current = { ...noBody, method };
        }
        continue;
      }
      if (raiseForStatus && res.status >= 400) {
        throw errorFromStatus(res.status, `${url.hostname} responded with HTTP ${res.status}`, { host: url.hostname });
      }
      return res;
    }
  };
}

function parseRef(ref: ResourceRef): { id: string; version?: string } {
  if (typeof ref !== "string") return ref;
  const at = ref.indexOf("@");
  return at === -1 ? { id: ref } : { id: ref.slice(0, at), version: ref.slice(at + 1) };
}

export function createContext(init: ContextInit): Context {
  const granted = expandPermissions(init.wire.permissions ?? []);
  const declared = expandPermissions(init.actionPermissions);
  // What the code may actually use: declared by the action AND granted by the workspace.
  const usable = new Set([...declared].filter((p) => granted.has(p)));
  const logger = createLogger(init.redactor, init.logs, init.echoLogs ?? false);
  const opt = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
  const w = init.wire;
  const env = opt(w.env) ?? "prod";
  const traceId = opt(w.trace_id);

  const present = (v: unknown) => v !== undefined && v !== null && v !== "";
  const config = {
    get: (key: string, fallback?: unknown) => (present(init.config[key]) ? init.config[key] : fallback),
    has: (key: string) => present(init.config[key]),
    require: (key: string) => {
      if (!present(init.config[key])) {
        throw new TapaworkerError("CONFIG_MISSING", `Configuration value "${key}" is not set`, { details: { key } });
      }
      return init.config[key];
    },
  } as ConfigReader;

  const secrets: SecretReader = {
    get: (key) => (typeof init.secrets[key] === "string" ? init.secrets[key] : undefined),
    has: (key) => typeof init.secrets[key] === "string" && init.secrets[key] !== "",
    require: (key) => {
      const v = init.secrets[key];
      if (typeof v !== "string" || v === "") {
        throw new TapaworkerError("CONFIG_MISSING", `Secret "${key}" is not set`, { details: { key } });
      }
      return v;
    },
  };

  const fetch = createGuardedFetch({
    allow: init.networkAllow,
    permissions: usable,
    env,
    ...(traceId ? { traceId } : {}),
    signal: init.signal,
    ...(init.fetch ? { fetch: init.fetch } : {}),
    logger,
    onRequest: () => {
      init.usage.external_calls = (init.usage.external_calls ?? 0) + 1;
    },
  });

  return {
    invocationId: init.invocationId,
    action: init.action,
    workspaceId: String(w.workspace_id ?? ""),
    departmentId: opt(w.department_id),
    workerId: String(w.worker_id ?? ""),
    unitId: opt(w.unit_id),
    taskId: opt(w.task_id),
    callId: opt(w.call_id),
    objectiveId: opt(w.objective_id),
    locale: opt(w.locale) ?? "en",
    timezone: opt(w.timezone) ?? "UTC",
    traceId,
    env,
    permissions: granted,
    deadline: init.deadline,
    remainingMs: () => Math.max(0, init.deadline.getTime() - Date.now()),
    signal: init.signal,
    config,
    secrets,
    logger,
    fetch,
    knowledge: {
      search: async (query, options) => {
        if (!usable.has("knowledge.read")) {
          throw permissionDenied("ctx.knowledge.search needs the knowledge.read permission", { permission: "knowledge.read" });
        }
        if (!init.knowledge) {
          throw new TapaworkerError("UPSTREAM_ERROR", "No knowledge base is available in this environment", { retryable: false });
        }
        const opts: KnowledgeSearchOptions = typeof options === "number" ? { limit: options } : { ...(options ?? {}) };
        opts.limit ??= 5;
        return init.knowledge.search(query, opts);
      },
    },
    resources: {
      invoke: async <T>(ref: ResourceRef, action: string, input: unknown) => {
        if (!init.resources) {
          throw new TapaworkerError("UPSTREAM_ERROR", `Resource invocation is not available here (${parseRef(ref).id}#${action})`, {
            retryable: false,
          });
        }
        return (await init.resources.invoke(ref, action, input, { invocationId: init.invocationId, traceId })) as T;
      },
    },
    recordUsage: (usage) => {
      for (const [k, v] of Object.entries(usage)) if (typeof v === "number" && Number.isFinite(v)) init.usage[k] = (init.usage[k] ?? 0) + v;
    },
  };
}
