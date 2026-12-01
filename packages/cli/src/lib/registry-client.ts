/**
 * Typed client for the developer registry API. spec/registry-api.yaml (OpenAPI 3.1) is the source of truth:
 * the types below mirror its component schemas and OPERATIONS mirrors its paths (a unit test keeps the two in
 * sync). The token goes only to the registry base URL, never to the upload URL, and is never logged.
 */
import { cliVersion } from "./paths.js";

export const API_VERSION = "1";

// ----- schemas (components/schemas) ----------------------------------------------------------------------------

export type Scope = "registry:read" | "registry:publish" | "registry:yank" | "requests:claim";

export type SubmissionState =
  | "uploaded"
  | "validating"
  | "validation_failed"
  | "in_review"
  | "changes_requested"
  | "approved"
  | "published"
  | "deprecated"
  | "yanked";

export type RegistryState = SubmissionState;

export interface ApiErrorBody {
  error: { code: string; message: string; hint?: string };
}

export interface Whoami {
  developer: { id: string; email: string; name: string; status: "active" | "suspended" };
  token: { id: string; name?: string | null; scopes: Scope[]; created_at?: string; expires_at: string };
  env: "prod" | "staging" | "dev";
  api_version: number;
  limits: { max_artifact_bytes: number; requests_per_minute?: number; uploads_per_day?: number; uploads_remaining_today?: number };
}

export interface CreateUploadRequest {
  resource_id: string;
  version: string;
  size: number;
  sha256: string;
  request_id?: string;
}

export interface Upload {
  upload_id: string;
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  expires_at: string;
  max_bytes?: number;
}

export interface CreateSubmissionRequest {
  upload_id: string;
  notes?: string;
  request_id?: string;
}

export interface ReportCheck {
  section?: string;
  name: string;
  status: "passed" | "failed" | "warning" | "skipped";
  message?: string;
  code?: string;
}

export interface ValidationReport {
  result: "passed" | "failed";
  summary?: { passed?: number; failed?: number; warnings?: number; skipped?: number };
  checks: ReportCheck[];
  developer_test_results?: Record<string, unknown> | null;
}

export interface Submission {
  id: string;
  resource_id: string;
  version: string;
  state: SubmissionState;
  request_id?: string | null;
  notes?: string | null;
  content_digest?: string | null;
  created_at: string;
  updated_at: string;
  error?: { code: string; message: string } | null;
  report?: ValidationReport | null;
  review?: { decision: "approved" | "changes_requested"; notes?: string | null; decided_at?: string } | null;
}

export interface Page<T> {
  items: T[];
  next_cursor?: string | null;
}

export interface ActionSummary {
  id: string;
  name?: string;
  description?: string;
  side_effects?: string;
  risk_level?: string;
  requires_approval?: boolean;
  permissions?: string[];
}

export interface ResourceVersion {
  resource_id: string;
  version: string;
  state: RegistryState;
  type?: string;
  runtime?: string | null;
  content_digest?: string | null;
  permissions?: string[];
  network_allow?: string[];
  actions?: ActionSummary[];
  submission_id?: string | null;
  created_at?: string;
  approved_at?: string | null;
  published_at?: string | null;
  deprecated?: { replacement?: string | null; message?: string | null; at?: string } | null;
  yanked?: { reason: string; at?: string } | null;
}

export interface Resource {
  id: string;
  name: string;
  description?: string;
  type?: string;
  tags?: string[];
  owner?: { developer_id?: string; name?: string };
  owned_by_you?: boolean;
  latest_published?: string | null;
  latest_version?: string | null;
  created_at?: string;
}

export interface SearchHit {
  id: string;
  version: string;
  name: string;
  description?: string;
  type?: string;
  score?: number;
}

export interface ResourceRequest {
  id: string;
  title: string;
  spec_md?: string;
  criteria?: string[];
  suggested_type?: string | null;
  status: "open" | "claimed" | "submitted" | "closed";
  claimed_by_you?: boolean;
  claim_expires_at?: string | null;
  submission_id?: string | null;
  created_at?: string;
}

// ----- operations (paths) --------------------------------------------------------------------------------------

/** operationId -> [method, path template]. Kept equal to spec/registry-api.yaml by a unit test. */
export const OPERATIONS = {
  whoami: ["GET", "/v1/whoami"],
  createUpload: ["POST", "/v1/uploads"],
  putUploadBlob: ["PUT", "/v1/uploads/{upload_id}/blob"],
  createSubmission: ["POST", "/v1/submissions"],
  listSubmissions: ["GET", "/v1/submissions"],
  getSubmission: ["GET", "/v1/submissions/{submission_id}"],
  getResource: ["GET", "/v1/resources/{resource_id}"],
  listVersions: ["GET", "/v1/resources/{resource_id}/versions"],
  getVersion: ["GET", "/v1/resources/{resource_id}/versions/{version}"],
  yankVersion: ["POST", "/v1/resources/{resource_id}/versions/{version}/yank"],
  deprecateVersion: ["POST", "/v1/resources/{resource_id}/versions/{version}/deprecate"],
  search: ["GET", "/v1/search"],
  listRequests: ["GET", "/v1/requests"],
  getRequest: ["GET", "/v1/requests/{request_id}"],
  claimRequest: ["POST", "/v1/requests/{request_id}/claim"],
  releaseRequest: ["POST", "/v1/requests/{request_id}/release"],
} as const satisfies Record<string, readonly ["GET" | "POST" | "PUT", string]>;

export type OperationId = keyof typeof OPERATIONS;

// ----- errors -------------------------------------------------------------------------------------------------

/** A non-2xx answer from the registry (`code` from the error envelope), or a network failure (`status` 0). */
export class RegistryApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  constructor(status: number, code: string, message: string, hint?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "RegistryApiError";
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// ----- client -------------------------------------------------------------------------------------------------

export interface RegistryClientOptions {
  baseUrl: string;
  token?: string | undefined;
  fetch?: typeof fetch;
  /** Per-request timeout (default 30 s). */
  timeoutMs?: number;
  /** Retries for GETs on 429/502/503/504 and network errors (default 2). */
  retries?: number;
  /** Longest Retry-After the client waits for (default 30 s); longer waits become errors. */
  maxRetryAfterSeconds?: number;
}

type Query = Record<string, string | number | boolean | undefined>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isLocalHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname);
}

export class RegistryClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly maxRetryAfter: number;

  constructor(opts: RegistryClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = opts.token;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.retries = opts.retries ?? 2;
    this.maxRetryAfter = opts.maxRetryAfterSeconds ?? 30;
  }

  /** Build the URL of an operation (path parameters are percent-encoded). */
  url(op: OperationId, params: Record<string, string> = {}, query: Query = {}): string {
    const path = OPERATIONS[op][1].replace(/\{(\w+)\}/g, (_, name: string) => {
      const v = params[name];
      if (v === undefined) throw new Error(`missing path parameter ${name}`);
      return encodeURIComponent(v);
    });
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") qs.set(k, String(v));
    const q = qs.toString();
    return `${this.baseUrl}${path}${q ? `?${q}` : ""}`;
  }

  async call<T>(op: OperationId, input: { params?: Record<string, string>; query?: Query; body?: unknown } = {}): Promise<T> {
    const method = OPERATIONS[op][0];
    const url = this.url(op, input.params, input.query);
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-tapaworker-api": API_VERSION,
      "user-agent": `tapaworker-cli/${cliVersion()} node/${process.versions.node}`,
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    let body: string | undefined;
    if (input.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(input.body);
    }
    const attempts = method === "GET" ? this.retries + 1 : 1;
    let last: RegistryApiError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(this.timeoutMs), redirect: "error" });
      } catch (err) {
        const cause = (err as { cause?: { code?: string; message?: string } }).cause;
        const reason = (err as Error).name === "TimeoutError" ? `timed out after ${this.timeoutMs} ms` : (cause?.code ?? cause?.message ?? (err as Error).message);
        last = new RegistryApiError(0, "network_error", `Cannot reach the registry at ${this.baseUrl} (${reason})`, "Check your connection and the profile's base URL (`tapaworker configure --list`).");
        if (attempt < attempts) {
          await sleep(500 * attempt);
          continue;
        }
        throw last;
      }
      if (res.ok) {
        const text = await res.text();
        if (!text) return undefined as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new RegistryApiError(res.status, "bad_response", `The registry sent a response that is not JSON (HTTP ${res.status})`);
        }
      }
      last = await toError(res);
      const transient = [429, 502, 503, 504].includes(res.status);
      if (transient && attempt < attempts) {
        const wait = last.retryAfterSeconds ?? attempt;
        if (wait <= this.maxRetryAfter) {
          await sleep(wait * 1000);
          continue;
        }
      }
      throw last;
    }
    throw last ?? new RegistryApiError(0, "error", "request failed");
  }

  // Identity
  whoami(): Promise<Whoami> {
    return this.call("whoami");
  }

  // Publishing
  createUpload(body: CreateUploadRequest): Promise<Upload> {
    return this.call("createUpload", { body });
  }

  /**
   * PUT the artifact bytes to the URL `createUpload` returned, with its headers verbatim (fetch adds
   * Content-Length). The Bearer token is never sent there. The URL must be https, or http on localhost or on
   * the registry's own host when the registry itself is plain http (local development).
   */
  async putUpload(upload: Upload, bytes: Uint8Array): Promise<void> {
    let target: URL;
    try {
      target = new URL(upload.url);
    } catch {
      throw new RegistryApiError(0, "bad_response", "The registry returned an invalid upload URL");
    }
    const base = new URL(this.baseUrl);
    const plainOk = target.protocol === "http:" && (isLocalHost(target.hostname) || (base.protocol === "http:" && base.host === target.host));
    if (target.protocol !== "https:" && !plainOk) throw new RegistryApiError(0, "bad_response", `Refusing to upload to a non-https URL (${target.origin})`);
    if (upload.method !== "PUT") throw new RegistryApiError(0, "bad_response", `Unsupported upload method ${String(upload.method)}`);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(upload.headers ?? {})) {
      const key = k.toLowerCase();
      if (key === "authorization" || key === "content-length" || key === "host") continue;
      headers[k] = v;
    }
    let res: Response;
    try {
      res = await this.fetchImpl(target.toString(), { method: "PUT", headers, body: bytes, signal: AbortSignal.timeout(Math.max(this.timeoutMs, 300_000)), redirect: "error" });
    } catch (err) {
      throw new RegistryApiError(0, "upload_failed", `The upload failed: ${(err as Error).message}`, "Run the command again; a new upload URL is requested each time.");
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const s3code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
      let envelope: ApiErrorBody | undefined;
      try {
        envelope = JSON.parse(text) as ApiErrorBody;
      } catch {
        /* S3 answers in XML */
      }
      throw new RegistryApiError(
        res.status,
        envelope?.error?.code ?? "upload_failed",
        envelope?.error?.message ?? `The upload was refused (HTTP ${res.status}${s3code ? `, ${s3code}` : ""})`,
        envelope?.error?.hint ?? (res.status === 403 ? "The upload URL may have expired (15 minutes); run the command again." : undefined),
      );
    }
  }

  createSubmission(body: CreateSubmissionRequest): Promise<Submission> {
    return this.call("createSubmission", { body });
  }

  listSubmissions(query: { resource_id?: string; version?: string; state?: SubmissionState; limit?: number; cursor?: string } = {}): Promise<Page<Submission>> {
    return this.call("listSubmissions", { query: { mine: "1", ...query } });
  }

  getSubmission(id: string): Promise<Submission> {
    return this.call("getSubmission", { params: { submission_id: id } });
  }

  // Resources
  getResource(id: string): Promise<Resource> {
    return this.call("getResource", { params: { resource_id: id } });
  }

  listVersions(id: string): Promise<Page<ResourceVersion>> {
    return this.call("listVersions", { params: { resource_id: id } });
  }

  getVersion(id: string, version: string): Promise<ResourceVersion> {
    return this.call("getVersion", { params: { resource_id: id, version } });
  }

  yankVersion(id: string, version: string, reason: string): Promise<ResourceVersion> {
    return this.call("yankVersion", { params: { resource_id: id, version }, body: { reason } });
  }

  deprecateVersion(id: string, version: string, body: { replacement?: string; message?: string } = {}): Promise<ResourceVersion> {
    return this.call("deprecateVersion", { params: { resource_id: id, version }, body });
  }

  search(q: string, limit?: number): Promise<Page<SearchHit>> {
    return this.call("search", { query: { q, limit } });
  }

  // Requests
  listRequests(status: "open" | "mine" = "open", query: { limit?: number; cursor?: string } = {}): Promise<Page<ResourceRequest>> {
    return this.call("listRequests", { query: { status, ...query } });
  }

  getRequest(id: string): Promise<ResourceRequest> {
    return this.call("getRequest", { params: { request_id: id } });
  }

  claimRequest(id: string): Promise<ResourceRequest> {
    return this.call("claimRequest", { params: { request_id: id } });
  }

  releaseRequest(id: string): Promise<ResourceRequest> {
    return this.call("releaseRequest", { params: { request_id: id } });
  }
}

async function toError(res: Response): Promise<RegistryApiError> {
  const retryAfterRaw = res.headers.get("retry-after");
  const retryAfter = retryAfterRaw && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined;
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as Partial<ApiErrorBody>;
    if (body.error && typeof body.error.code === "string" && typeof body.error.message === "string") {
      return new RegistryApiError(res.status, body.error.code, body.error.message, body.error.hint, retryAfter);
    }
  } catch {
    /* not the envelope (a proxy error page, for example) */
  }
  const fallback: Record<number, string> = { 401: "unauthorized", 403: "forbidden", 404: "not_found", 413: "too_large", 426: "api_version_unsupported", 429: "rate_limited" };
  return new RegistryApiError(res.status, fallback[res.status] ?? (res.status >= 500 ? "unavailable" : "error"), `The registry answered HTTP ${res.status}`, undefined, retryAfter);
}
