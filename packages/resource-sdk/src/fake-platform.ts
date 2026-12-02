/**
 * An in-memory platform gateway for local development and tests: every op of spec/platform-gateway.schema.json on
 * in-memory state, with the gateway's request rules (the schema), limits (approval_required), safe mode,
 * idempotent replay and connection checks (CONFIG_MISSING). `tapaworker dev` builds one from tapaworker.mocks.json;
 * @tapaworker/testing wraps it in FakeCRM / FakeEmail / FakeCalendar / FakeKnowledge views and a fake gateway server.
 *
 * Nothing here talks to the network.
 */
import type { CallInfo, CrmContact, KnowledgeHit, PlatformServices } from "./capabilities.js";
import { TapaworkerError, isErrorCode, type ErrorCode } from "./errors.js";
import { gatewayServices, idempotencyKey, type GatewayClient } from "./platform.js";

export interface FakeLimit {
  per_call: number;
  per_day: number;
}

/** Default limits (spec/permissions.yaml `limits`). */
export const DEFAULT_PLATFORM_LIMITS: Readonly<Record<"email.send" | "crm.write", FakeLimit>> = {
  "email.send": { per_call: 20, per_day: 200 },
  "crm.write": { per_call: 50, per_day: 500 },
};
/** Recipients or records per call even after approval. */
export const HARD_MAX_ITEMS = 500;

export const GATEWAY_OPS: Readonly<Record<string, { permission: string | null; counts: "recipients" | "records" | null; write: boolean; request: string }>> = {
  "knowledge/search": { permission: "knowledge.read", counts: null, write: false, request: "KnowledgeSearchRequest" },
  "knowledge/documents": { permission: "knowledge.write", counts: null, write: true, request: "KnowledgeAddDocumentRequest" },
  "knowledge/documents/delete": { permission: "knowledge.write", counts: null, write: true, request: "KnowledgeDeleteDocumentRequest" },
  "crm/contacts/search": { permission: "crm.read", counts: null, write: false, request: "CrmContactSearchRequest" },
  "crm/contacts/get": { permission: "crm.read", counts: null, write: false, request: "CrmContactGetRequest" },
  "crm/contacts/upsert": { permission: "crm.write", counts: "records", write: true, request: "CrmContactUpsertRequest" },
  "crm/notes": { permission: "crm.write", counts: "records", write: true, request: "CrmNoteRequest" },
  "email/send": { permission: "email.send", counts: "recipients", write: true, request: "EmailSendRequest" },
  "calendar/availability": { permission: "calendar.read", counts: null, write: false, request: "CalendarAvailabilityRequest" },
  "calendar/bookings": { permission: "calendar.write", counts: null, write: true, request: "CalendarBookingRequest" },
  "calendar/bookings/cancel": { permission: "calendar.write", counts: null, write: true, request: "CalendarCancelRequest" },
  "resources/invoke": { permission: null, counts: null, write: false, request: "ResourceInvokeRequest" },
};

export interface FakeKnowledgeDoc {
  id?: string;
  text: string;
  title?: string;
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface FakeEmailRecord {
  message_id: string;
  to: string;
  /** "to" or "cc": the copy this record is. */
  kind: "to" | "cc";
  subject: string;
  text: string;
  html?: string;
  reply_to?: string;
  /** Held by safe mode instead of being sent. */
  captured: boolean;
}

export interface FakeBooking {
  uid: string;
  start: string;
  attendee: { name: string; email: string; time_zone: string; phone?: string };
  notes?: string;
  cancelled: boolean;
  cancel_reason?: string;
}

export type FakeResourceHandler = (input: unknown, ref: string) => unknown;
export type FakeResourceMock = { output?: unknown; error?: { code: string; message: string; retryable?: boolean; details?: Record<string, unknown> } } | FakeResourceHandler;

export interface FakePlatformOptions {
  /** Knowledge base documents. */
  knowledge?: FakeKnowledgeDoc[];
  /** CRM contacts. */
  contacts?: Array<Partial<CrmContact> & { id?: string }>;
  /** Free calendar slots (ISO 8601). Default: none. */
  slots?: string[];
  /** Other resources, keyed "<id>#<action>" (any range). */
  resources?: Record<string, FakeResourceMock>;
  /** Limits per permission (default DEFAULT_PLATFORM_LIMITS). */
  limits?: Partial<Record<"email.send" | "crm.write", FakeLimit>>;
  /** Behave like an Owner-approved re-run: limits are lifted up to HARD_MAX_ITEMS. */
  approved?: boolean;
  /** Safe mode: email outside `safeDomains` is captured, not sent (default false). */
  safeMode?: boolean;
  /** Default ["tapaworker.in"]. */
  safeDomains?: string[];
  /** Which workspace connections exist (default all true); a missing one answers CONFIG_MISSING. */
  connected?: { crm?: boolean; calendar?: boolean; email?: boolean };
  /** Validate request bodies against spec/platform-gateway.schema.json (default true). */
  validate?: boolean;
}

export interface FakeCall {
  op: string;
  body: Record<string, unknown>;
  idempotencyKey: string | undefined;
  /** "ok" or the error code. */
  outcome: string;
  replayed: boolean;
}

type Validator = (op: string, body: unknown) => Array<{ path: string; message: string }>;
let schemaValidator: Promise<Validator | undefined> | undefined;

/** Lazily compile the gateway request schemas (needs @tapaworker/manifest; skipped if it is unavailable). */
async function loadValidator(): Promise<Validator | undefined> {
  schemaValidator ??= (async () => {
    try {
      const specifier = "@tapaworker/manifest";
      const m = (await import(specifier)) as {
        platformGatewaySchema(): Record<string, unknown>;
        jsonSchemaAjv(): {
          getSchema(ref: string): ((v: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string }> | null } | undefined;
          addSchema(s: unknown): void;
        };
      };
      const schema = m.platformGatewaySchema();
      const id = String(schema.$id);
      const ajv = m.jsonSchemaAjv();
      if (!ajv.getSchema(id)) ajv.addSchema(schema);
      return (op: string, body: unknown) => {
        const name = GATEWAY_OPS[op]?.request;
        const validate = name ? ajv.getSchema(`${id}#/$defs/${name}`) : undefined;
        if (!validate || validate(body)) return [];
        return (validate.errors ?? []).slice(0, 20).map((e) => ({ path: e.instancePath || "/", message: e.message ?? "invalid" }));
      };
    } catch {
      return undefined;
    }
  })();
  return schemaValidator;
}

const fail = (code: ErrorCode, message: string, details?: Record<string, unknown>, retryable?: boolean) =>
  new TapaworkerError(code, message, { ...(details ? { details } : {}), ...(retryable === undefined ? {} : { retryable }) });

const tokenize = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** The in-memory platform. Every op is `handle(op, body)`, exactly as the gateway would see it. */
export class FakePlatform {
  readonly knowledgeDocs: Array<FakeKnowledgeDoc & { id: string; added: boolean }>;
  readonly contacts: CrmContact[];
  readonly notes: Array<{ note_id: string; contact_id: string; body: string }> = [];
  readonly emails: FakeEmailRecord[] = [];
  readonly slots: string[];
  readonly bookings: FakeBooking[] = [];
  readonly resources: Record<string, FakeResourceMock>;
  /** Every call, in order (failed ones included). */
  readonly calls: FakeCall[] = [];
  /** Counted usage per permission (the fake's "day" is its lifetime). */
  readonly usage: Record<string, number> = {};
  options: FakePlatformOptions;
  private readonly forced = new Map<string, TapaworkerError>();
  private readonly replay = new Map<string, Record<string, unknown>>();
  private seq = 0;

  constructor(options: FakePlatformOptions = {}) {
    this.options = options;
    this.knowledgeDocs = (options.knowledge ?? []).map((d, i) => ({ ...d, id: d.id ?? `doc_${i + 1}`, added: false }));
    this.contacts = (options.contacts ?? []).map((c, i) => ({ email: null, phone: null, firstname: null, lastname: null, company: null, ...c, id: c.id ?? `c_${i + 1}` }));
    this.slots = [...(options.slots ?? [])];
    this.resources = { ...(options.resources ?? {}) };
  }

  /** Make every later call of `op` fail with this error (until `clearFailures`). */
  failNext(op: string, code: ErrorCode, message = "simulated failure", details?: Record<string, unknown>, retryable?: boolean): void {
    this.forced.set(op, fail(code, message, details, retryable));
  }

  clearFailures(): void {
    this.forced.clear();
  }

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  private connected(service: "crm" | "calendar" | "email"): void {
    if (this.options.connected?.[service] === false) {
      throw fail("CONFIG_MISSING", `No ${service} is connected to this workspace`, { service });
    }
  }

  private limit(permission: "email.send" | "crm.write", count: number): void {
    const lim = { ...DEFAULT_PLATFORM_LIMITS[permission], ...(this.options.limits?.[permission] ?? {}) };
    const used = this.usage[permission] ?? 0;
    if (this.options.approved) {
      if (count > HARD_MAX_ITEMS) throw fail("INVALID_INPUT", `${count} is over the hard maximum of ${HARD_MAX_ITEMS} per call`, { permission, limit: HARD_MAX_ITEMS, requested: count });
    } else if (count > lim.per_call) {
      throw fail("PERMISSION_DENIED", `${count} is over the limit of ${lim.per_call} per call; the workspace owner must approve`, {
        reason: "approval_required",
        permission,
        window: "call",
        limit: lim.per_call,
        requested: count,
      });
    } else if (used + count > lim.per_day) {
      throw fail("PERMISSION_DENIED", `${used + count} is over the limit of ${lim.per_day} per day; the workspace owner must approve`, {
        reason: "approval_required",
        permission,
        window: "day",
        limit: lim.per_day,
        requested: used + count,
      });
    }
    this.usage[permission] = used + count;
  }

  /** Run one gateway op. Returns the response `data`, or throws the gateway's error. */
  async handle(op: string, body: Record<string, unknown>, meta: { idempotencyKey?: string } = {}): Promise<Record<string, unknown>> {
    const spec = GATEWAY_OPS[op];
    const record: FakeCall = { op, body, idempotencyKey: meta.idempotencyKey, outcome: "ok", replayed: false };
    this.calls.push(record);
    try {
      if (!spec) throw fail("NOT_FOUND", `Unknown platform op ${op}`);
      const replayKey = spec.write && meta.idempotencyKey ? `${op}\n${meta.idempotencyKey}` : undefined;
      if (replayKey && this.replay.has(replayKey)) {
        record.replayed = true;
        return structuredClone(this.replay.get(replayKey) as Record<string, unknown>);
      }
      const forced = this.forced.get(op);
      if (forced) throw forced;
      if (this.options.validate !== false) {
        const validator = await loadValidator();
        const errors = validator ? validator(op, body) : [];
        if (errors.length) throw fail("INVALID_INPUT", `Invalid request for ${op}: ${errors.map((e) => `${e.path} ${e.message}`).join("; ")}`, { errors });
      }
      const data = await this.dispatch(op, body);
      if (replayKey) this.replay.set(replayKey, structuredClone(data));
      return data;
    } catch (err) {
      record.outcome = err instanceof TapaworkerError ? err.code : "INTERNAL";
      throw err;
    }
  }

  private async dispatch(op: string, b: Record<string, unknown>): Promise<Record<string, unknown>> {
    switch (op) {
      case "knowledge/search": {
        const q = new Set(tokenize(String(b.query ?? "")));
        const filters = (b.filters ?? {}) as Record<string, unknown>;
        const limit = typeof b.limit === "number" ? b.limit : 5;
        const results: KnowledgeHit[] = this.knowledgeDocs
          .filter((d) => Object.entries(filters).every(([k, v]) => JSON.stringify(d.metadata?.[k]) === JSON.stringify(v)))
          .map((d) => {
            const words = tokenize(`${d.title ?? ""} ${d.text}`);
            const matched = words.filter((w) => q.has(w)).length;
            const hit: KnowledgeHit = { id: d.id, text: d.text, score: words.length ? Math.round((matched / Math.sqrt(words.length)) * 10_000) / 10_000 : 0 };
            hit.title = d.title ?? null;
            hit.source = d.source ?? null;
            hit.metadata = d.metadata ?? {};
            return hit;
          })
          .filter((h) => h.score > 0)
          .sort((x, y) => y.score - x.score)
          .slice(0, limit);
        return { results };
      }
      case "knowledge/documents": {
        const id = this.id("doc");
        const doc = { id, title: String(b.title), text: String(b.text), added: true, metadata: { mime: b.mime ?? "text/plain", ...(b.source_ref ? { source_ref: b.source_ref } : {}) } } as FakeKnowledgeDoc & { id: string; added: boolean };
        if (typeof b.source_ref === "string") doc.source = b.source_ref;
        this.knowledgeDocs.push(doc);
        return { document_id: id, status: "indexed" };
      }
      case "knowledge/documents/delete": {
        const i = this.knowledgeDocs.findIndex((d) => d.id === b.document_id && d.added);
        if (i === -1) throw fail("NOT_FOUND", `No document ${String(b.document_id)} added by this resource`);
        this.knowledgeDocs.splice(i, 1);
        return { deleted: true };
      }
      case "crm/contacts/search": {
        this.connected("crm");
        const limit = typeof b.limit === "number" ? b.limit : 10;
        const email = typeof b.email === "string" ? b.email.toLowerCase() : undefined;
        const phone = typeof b.phone === "string" ? digits(b.phone) : undefined;
        const query = typeof b.query === "string" ? b.query.toLowerCase() : undefined;
        const contacts = this.contacts
          .filter((c) => {
            if (email !== undefined && (c.email ?? "").toLowerCase() !== email) return false;
            if (phone !== undefined && (!digits(c.phone) || !(digits(c.phone).endsWith(phone) || phone.endsWith(digits(c.phone))))) return false;
            if (query !== undefined && ![c.firstname, c.lastname, c.email, c.company, `${c.firstname ?? ""} ${c.lastname ?? ""}`].some((v) => (v ?? "").toLowerCase().includes(query))) return false;
            return true;
          })
          .slice(0, limit);
        return { contacts: structuredClone(contacts) };
      }
      case "crm/contacts/get": {
        this.connected("crm");
        const c = this.contacts.find((x) => x.id === b.id);
        if (!c) throw fail("NOT_FOUND", `No contact ${String(b.id)}`);
        return { contact: structuredClone(c) };
      }
      case "crm/contacts/upsert": {
        this.connected("crm");
        const records = (b.records ?? []) as Array<{ email?: string; phone?: string; properties?: Record<string, unknown> }>;
        this.limit("crm.write", records.length);
        const ids = records.map((r) => {
          let c = r.email ? this.contacts.find((x) => (x.email ?? "").toLowerCase() === r.email?.toLowerCase()) : undefined;
          c ??= r.phone ? this.contacts.find((x) => digits(x.phone) !== "" && digits(x.phone) === digits(r.phone)) : undefined;
          if (!c) {
            c = { id: this.id("c"), email: r.email ?? null, phone: r.phone ?? null, firstname: null, lastname: null, company: null };
            this.contacts.push(c);
          }
          if (r.email) c.email = r.email;
          if (r.phone) c.phone = r.phone;
          Object.assign(c, r.properties ?? {});
          return c.id;
        });
        return { ids };
      }
      case "crm/notes": {
        this.connected("crm");
        if (!this.contacts.some((x) => x.id === b.contact_id)) throw fail("NOT_FOUND", `No contact ${String(b.contact_id)}`);
        this.limit("crm.write", 1);
        const note_id = this.id("n");
        this.notes.push({ note_id, contact_id: String(b.contact_id), body: String(b.body) });
        return { note_id };
      }
      case "email/send": {
        this.connected("email");
        const to = (b.to ?? []) as string[];
        const cc = (b.cc ?? []) as string[];
        this.limit("email.send", to.length + cc.length);
        const safeDomains = (this.options.safeDomains ?? ["tapaworker.in"]).map((d) => d.toLowerCase());
        let sent = 0;
        let captured = 0;
        const message_ids: string[] = [];
        for (const [kind, list] of [["to", to], ["cc", cc]] as const) {
          for (const addr of list) {
            const isCaptured = Boolean(this.options.safeMode) && !safeDomains.includes(addr.split("@").pop()?.toLowerCase() ?? "");
            const message_id = this.id("msg");
            const rec: FakeEmailRecord = { message_id, to: addr, kind, subject: String(b.subject), text: String(b.text), captured: isCaptured };
            if (typeof b.html === "string") rec.html = b.html;
            if (typeof b.reply_to === "string") rec.reply_to = b.reply_to;
            this.emails.push(rec);
            if (isCaptured) captured += 1;
            else sent += 1;
            message_ids.push(message_id);
          }
        }
        return { sent, captured, message_ids };
      }
      case "calendar/availability": {
        this.connected("calendar");
        const start = String(b.start_date);
        const end = String(b.end_date);
        const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000;
        if (!(days >= 0) || days > 14) throw fail("INVALID_INPUT", "end_date must be on or after start_date and at most 14 days later", { errors: [{ path: "/end_date", message: "range" }] });
        const booked = new Set(this.bookings.filter((x) => !x.cancelled).map((x) => x.start));
        const slots = this.slots.filter((s) => s.slice(0, 10) >= start && s.slice(0, 10) <= end && !booked.has(s)).sort();
        return { slots };
      }
      case "calendar/bookings": {
        this.connected("calendar");
        const start = String(b.start);
        if (this.slots.length > 0 && !this.slots.includes(start)) throw fail("INVALID_INPUT", `${start} is not an available slot`, { errors: [{ path: "/start", message: "not an available slot" }] });
        if (this.bookings.some((x) => !x.cancelled && x.start === start)) throw fail("INVALID_INPUT", `${start} is already booked`, { errors: [{ path: "/start", message: "already booked" }] });
        const uid = this.id("bk");
        const booking: FakeBooking = { uid, start, attendee: b.attendee as FakeBooking["attendee"], cancelled: false };
        if (typeof b.notes === "string") booking.notes = b.notes;
        this.bookings.push(booking);
        return { uid, start };
      }
      case "calendar/bookings/cancel": {
        this.connected("calendar");
        const booking = this.bookings.find((x) => x.uid === b.uid);
        if (!booking) throw fail("NOT_FOUND", `No booking ${String(b.uid)}`);
        booking.cancelled = true;
        if (typeof b.reason === "string") booking.cancel_reason = b.reason;
        return { cancelled: true };
      }
      case "resources/invoke": {
        const ref = String(b.ref);
        const id = ref.split("@")[0] as string;
        const key = `${id}#${String(b.action)}`;
        // Own keys only: a caller-chosen name must never reach Object.prototype (CodeQL js/unvalidated-dynamic-method-call).
        const mock = Object.hasOwn(this.resources, key) ? this.resources[key] : undefined;
        if (!mock) throw fail("NOT_FOUND", `No mock for ${id}#${String(b.action)}`, { reason: "dependency_not_installed" });
        if (typeof mock === "function") return { output: (await mock(b.input, ref)) ?? null };
        if (mock.error) {
          const code = isErrorCode(mock.error.code) ? mock.error.code : "INTERNAL";
          throw fail(code, mock.error.message, mock.error.details, mock.error.retryable);
        }
        return { output: mock.output ?? null };
      }
      default:
        throw fail("NOT_FOUND", `Unknown platform op ${op}`);
    }
  }

  /** An in-process GatewayClient over this fake (no socket). */
  client(): GatewayClient {
    return {
      call: (op, body, info: CallInfo) => this.handle(op, body, { idempotencyKey: info.idempotencyKey ?? idempotencyKey(info, op, body) }),
    };
  }

  /** The typed services (`{ knowledge, resources, crm, email, calendar }`) over this fake, in process. */
  services(): Required<PlatformServices> {
    return gatewayServices(this.client());
  }
}
