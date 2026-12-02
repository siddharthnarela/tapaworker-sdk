/**
 * The platform gateway client (SPEC.md section 3.4).
 *
 * Every call is `POST http://platform.internal/v1/<op>` written in ABSOLUTE FORM on a plain connection to the
 * egress proxy given in the invocation envelope, with `Proxy-Authorization: Basic base64("tw:" + token)`. It uses
 * node:http directly with its own connection (agent: false), never the global fetch dispatcher or the process proxy
 * settings, never CONNECT and never a DNS lookup of platform.internal.
 *
 * The runtime bootstrap calls `createGatewayServices({ url, proxyUrl, token })` per invocation and passes the
 * services to the runner (`handleRequestText(text, { services })`).
 */
import { createHash } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type {
  CalendarClient,
  CallInfo,
  CrmClient,
  CrmContact,
  EmailClient,
  KnowledgeClient,
  KnowledgeHit,
  PlatformServices,
  ResourceInvoker,
} from "./capabilities.js";
import { parseResourceRef } from "./capabilities.js";
import { DEFAULT_RETRYABLE, TapaworkerError, isErrorCode, type ErrorCode } from "./errors.js";

export const PLATFORM_HOST = "platform.internal";
export const PLATFORM_BASE_URL = `http://${PLATFORM_HOST}/v1`;
/** Request and response bodies are limited to 1 MB by the proxy. */
export const MAX_GATEWAY_BODY_BYTES = 1_048_576;
/** Upper bound of one gateway call when the action has no deadline. */
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const OP_RE = /^[a-z0-9][a-z0-9/_.-]{0,99}$/;

export interface GatewayOptions {
  /** The gateway base URL from the envelope (`http://platform.internal/v1`). */
  url: string;
  /** The egress proxy URL from the envelope (`http://10.0.0.5:3128`). */
  proxyUrl: string;
  /** The invocation's egress token. */
  token: string;
}

/** The status the gateway uses for each code (spec/platform-gateway.schema.json x-status-for-code). */
export const GATEWAY_STATUS_FOR_CODE: Readonly<Partial<Record<ErrorCode, number>>> = {
  INVALID_INPUT: 400,
  UNAUTHORIZED: 401,
  PERMISSION_DENIED: 403,
  NOT_FOUND: 404,
  CONFIG_MISSING: 412,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  UPSTREAM_ERROR: 502,
  TIMEOUT: 504,
};

/** JSON with object keys sorted and no whitespace; non-ASCII characters are written as-is. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The default Idempotency-Key: hex SHA-256 of `<scope>\n<op>\n<canonical body>`, where scope is the task id, else
 * the trace id, else the invocation id.
 */
export function idempotencyKey(scope: { taskId?: string | undefined; traceId?: string | undefined; invocationId: string }, op: string, body: unknown): string {
  const s = scope.taskId || scope.traceId || scope.invocationId;
  return createHash("sha256").update(`${s}\n${op}\n${canonicalJson(body)}`, "utf8").digest("hex");
}

/** Drop undefined values (optional fields the caller did not give are not sent). */
function compact<T extends Record<string, unknown>>(body: T): T {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as T;
}

/** Map a non-gateway response (proxy errors, crashes) to an SDK error by status. */
export function errorForStatus(status: number, message?: string): TapaworkerError {
  const text = message ?? `The platform gateway answered HTTP ${status}`;
  const details = { status };
  if (status === 407) return new TapaworkerError("PERMISSION_DENIED", "The platform refused this invocation's token", { details: { ...details, reason: "token_invalid" } });
  if (status === 400 || status === 413 || status === 422) return new TapaworkerError("INVALID_INPUT", text, { details });
  if (status === 401) return new TapaworkerError("UNAUTHORIZED", text, { details });
  if (status === 403) return new TapaworkerError("PERMISSION_DENIED", text, { details });
  if (status === 404) return new TapaworkerError("NOT_FOUND", text, { details });
  if (status === 412) return new TapaworkerError("CONFIG_MISSING", text, { details });
  if (status === 429) return new TapaworkerError("RATE_LIMITED", text, { details });
  if (status === 504) return new TapaworkerError("TIMEOUT", text, { details });
  if (status === 408 || status >= 500) return new TapaworkerError("UPSTREAM_ERROR", text, { details });
  return new TapaworkerError("UPSTREAM_ERROR", text, { details, retryable: false });
}

/**
 * Turn a gateway response into the op's `data`, or throw the matching TapaworkerError. A gateway error body keeps
 * its code, message, retryable and details (details.reason included) unchanged.
 */
export function parseGatewayResponse(status: number, text: string): Record<string, unknown> {
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const b = body as { ok?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown; retryable?: unknown; details?: unknown } } | undefined;
  if (b && typeof b === "object" && b.ok === true && status >= 200 && status < 300) {
    return b.data && typeof b.data === "object" && !Array.isArray(b.data) ? (b.data as Record<string, unknown>) : {};
  }
  if (b && typeof b === "object" && b.ok === false && b.error && typeof b.error === "object") {
    const e = b.error;
    const message = typeof e.message === "string" && e.message ? e.message : `The platform gateway answered HTTP ${status}`;
    const details = e.details && typeof e.details === "object" && !Array.isArray(e.details) ? (e.details as Record<string, unknown>) : undefined;
    if (!isErrorCode(e.code)) {
      throw new TapaworkerError("UPSTREAM_ERROR", message, { details: { ...(details ?? {}), status, code_received: String(e.code) } });
    }
    const retryable = typeof e.retryable === "boolean" ? e.retryable : DEFAULT_RETRYABLE[e.code];
    throw new TapaworkerError(e.code, message, { retryable, ...(details ? { details } : {}) });
  }
  if (status >= 200 && status < 300) throw new TapaworkerError("UPSTREAM_ERROR", "The platform gateway sent an unexpected response", { details: { status } });
  throw errorForStatus(status);
}

/** A low-level client: one method per gateway op path. */
export interface GatewayClient {
  call(op: string, body: Record<string, unknown>, info: CallInfo): Promise<Record<string, unknown>>;
}

/** Create the raw gateway client (createGatewayServices wraps it in the typed services). */
export function createGatewayClient(options: GatewayOptions): GatewayClient {
  const base = new URL(options.url);
  if (base.protocol !== "http:") throw new TypeError(`The platform gateway URL must be http:// (got ${base.protocol})`);
  const basePath = base.pathname.replace(/\/+$/, "");
  const proxy = new URL(options.proxyUrl);
  if (proxy.protocol !== "http:") throw new TypeError(`The egress proxy URL must be http:// (got ${proxy.protocol})`);
  const proxyHost = proxy.hostname.replace(/^\[(.*)\]$/, "$1");
  const proxyPort = proxy.port ? Number(proxy.port) : 80;
  const auth = `Basic ${Buffer.from(`tw:${options.token}`, "utf8").toString("base64")}`;

  return {
    call(op, body, info) {
      if (!OP_RE.test(op) || op.includes("..")) return Promise.reject(new TapaworkerError("INTERNAL", `Invalid gateway op ${JSON.stringify(op)}`));
      const payload = Buffer.from(JSON.stringify(body), "utf8");
      if (payload.length > MAX_GATEWAY_BODY_BYTES) {
        return Promise.reject(new TapaworkerError("INVALID_INPUT", `The request to ${op} is larger than 1 MB`, { details: { op, bytes: payload.length } }));
      }
      const remaining = info.deadline ? info.deadline.getTime() - Date.now() : DEFAULT_CALL_TIMEOUT_MS;
      if (remaining <= 0) return Promise.reject(new TapaworkerError("TIMEOUT", `No time left to call ${op}`));
      const headers: Record<string, string> = {
        Host: base.host,
        "Proxy-Authorization": auth,
        "Content-Type": "application/json",
        "Content-Length": String(payload.length),
        Accept: "application/json",
        "Idempotency-Key": info.idempotencyKey ?? idempotencyKey(info, op, body),
        Connection: "close",
      };
      if (info.traceId) headers["X-Tapaworker-Trace"] = info.traceId;

      return new Promise<Record<string, unknown>>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          info.signal?.removeEventListener("abort", onAbort);
          fn();
        };
        const req = httpRequest({
          host: proxyHost,
          port: proxyPort,
          method: "POST",
          path: `${base.protocol}//${base.host}${basePath}/${op}`, // absolute form: the proxy forwards it
          headers,
          agent: false,
          setHost: false,
        });
        const timeout = () => {
          req.destroy();
          finish(() => reject(new TapaworkerError("TIMEOUT", `The platform call ${op} did not finish in time`)));
        };
        const timer = setTimeout(timeout, Math.min(remaining, DEFAULT_CALL_TIMEOUT_MS * 4));
        const onAbort = () => timeout();
        if (info.signal?.aborted) return timeout();
        info.signal?.addEventListener("abort", onAbort, { once: true });

        req.on("response", (res: IncomingMessage) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_GATEWAY_BODY_BYTES) {
              req.destroy();
              finish(() => reject(new TapaworkerError("UPSTREAM_ERROR", `The response of ${op} is larger than 1 MB`, { retryable: false })));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () =>
            finish(() => {
              try {
                resolve(parseGatewayResponse(res.statusCode ?? 0, Buffer.concat(chunks).toString("utf8")));
              } catch (err) {
                reject(err);
              }
            }),
          );
          res.on("error", () => finish(() => reject(new TapaworkerError("UPSTREAM_ERROR", `The connection broke while reading ${op}`))));
        });
        req.on("error", (err: NodeJS.ErrnoException) =>
          finish(() =>
            reject(new TapaworkerError("UPSTREAM_ERROR", `Could not reach the platform gateway for ${op}`, { details: { op, reason: err.code ?? "connection_failed" } })),
          ),
        );
        req.end(payload);
      });
    },
  };
}

/** The typed services over a gateway client (also used by the fake gateway in @tapaworker/testing). */
export function gatewayServices(client: GatewayClient): Required<PlatformServices> {
  const knowledge: Required<KnowledgeClient> = {
    async search(query, options, call) {
      const data = await client.call("knowledge/search", compact({ query, limit: options.limit, filters: options.filters }), call ?? { invocationId: "unknown", traceId: undefined });
      return (Array.isArray(data.results) ? data.results : []) as KnowledgeHit[];
    },
    async addDocument(document, call) {
      const data = await client.call("knowledge/documents", compact({ title: document.title, text: document.text, mime: document.mime, source_ref: document.source_ref }), call);
      return data as { document_id: string; status: string };
    },
    async deleteDocument(documentId, call) {
      return (await client.call("knowledge/documents/delete", { document_id: documentId }, call)) as { deleted: boolean };
    },
  };
  const crm: CrmClient = {
    async searchContacts(query, call) {
      const data = await client.call("crm/contacts/search", compact({ email: query.email, phone: query.phone, query: query.query, limit: query.limit }), call);
      return (Array.isArray(data.contacts) ? data.contacts : []) as CrmContact[];
    },
    async getContact(id, call) {
      return (await client.call("crm/contacts/get", { id }, call)).contact as CrmContact;
    },
    async upsertContacts(records, call) {
      return (await client.call("crm/contacts/upsert", { records }, call)) as { ids: string[] };
    },
    async createNote(note, call) {
      return (await client.call("crm/notes", { contact_id: note.contact_id, body: note.body }, call)) as { note_id: string };
    },
  };
  const email: EmailClient = {
    async send(m, call) {
      const body = compact({ to: m.to, cc: m.cc, subject: m.subject, text: m.text, html: m.html, reply_to: m.reply_to });
      return (await client.call("email/send", body, call)) as { sent: number; captured: number; message_ids: string[] };
    },
  };
  const calendar: CalendarClient = {
    async availability(q, call) {
      const data = await client.call("calendar/availability", compact({ start_date: q.start_date, end_date: q.end_date, time_zone: q.time_zone }), call);
      return (Array.isArray(data.slots) ? data.slots : []) as string[];
    },
    async createBooking(b, call) {
      return (await client.call("calendar/bookings", compact({ start: b.start, attendee: b.attendee, notes: b.notes }), call)) as { uid: string; start: string };
    },
    async cancelBooking(uid, reason, call) {
      return (await client.call("calendar/bookings/cancel", compact({ uid, reason }), call)) as { cancelled: boolean };
    },
  };
  const resources: ResourceInvoker = {
    async invoke(ref, action, input, call) {
      const r = parseResourceRef(ref);
      const data = await client.call("resources/invoke", { ref: r.version ? `${r.id}@${r.version}` : r.id, action, input: input ?? {} }, call);
      return data.output ?? null;
    },
  };
  return { knowledge, crm, email, calendar, resources };
}

/**
 * The platform services for one invocation: `{ knowledge, resources, crm, email, calendar }`, all calling the
 * platform gateway through the egress proxy. Called by the runtime bootstrap with the envelope's values.
 */
export function createGatewayServices(options: GatewayOptions): Required<PlatformServices> {
  return gatewayServices(createGatewayClient(options));
}
