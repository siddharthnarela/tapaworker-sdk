/**
 * Platform capabilities (SPEC.md sections 3.3 and 3.4): ctx.knowledge, ctx.crm, ctx.email, ctx.calendar and
 * ctx.resources. Each capability checks LOCALLY that its permission is usable by the running action (declared by
 * the action and granted by the workspace) before it calls a service, so a missing permission fails the same way
 * in a local test as on the platform: PERMISSION_DENIED with details.reason "permission_not_granted", nothing sent.
 *
 * The services behind them are pluggable: the platform gateway client (createGatewayServices, platform.ts), the
 * mocks of `tapaworker dev` (tapaworker.mocks.json) or the fakes of @tapaworker/testing.
 */
import { TapaworkerError } from "./errors.js";

// ------------------------------------------------------------------ wire types (spec/platform-gateway.schema.json)

export interface KnowledgeHit {
  id: string;
  text: string;
  score: number;
  title?: string | null;
  source?: string | null;
  metadata?: Record<string, unknown>;
}

export interface KnowledgeSearchOptions {
  /** 1-50, default 5. */
  limit?: number;
  filters?: Record<string, unknown>;
}

export interface KnowledgeDocument {
  title: string;
  /** Up to 200 000 characters. */
  text: string;
  /** Default text/plain. */
  mime?: "text/plain" | "text/markdown";
  /** Your own reference (URL, record id), shown with search results. */
  source_ref?: string;
}

export interface KnowledgeDocumentResult {
  document_id: string;
  status: string;
}

export interface CrmContact {
  id: string;
  email?: string | null;
  phone?: string | null;
  firstname?: string | null;
  lastname?: string | null;
  company?: string | null;
  [extra: string]: unknown;
}

/** At least one of email, phone or query. */
export interface CrmContactSearch {
  email?: string;
  phone?: string;
  query?: string;
  /** 1-50, default 10. */
  limit?: number;
}

/** Matched on email, then phone. `properties` are CRM property names (firstname, lastname, company, ...). */
export interface CrmContactRecord {
  email?: string;
  phone?: string;
  properties?: Record<string, string | number | boolean | null>;
}

export interface CrmNote {
  contact_id: string;
  /** Up to 10 000 characters. */
  body: string;
}

export interface EmailMessage {
  to: string[];
  cc?: string[];
  /** Up to 200 characters. */
  subject: string;
  /** Up to 100 000 characters. */
  text: string;
  html?: string;
  reply_to?: string;
}

export interface EmailSendResult {
  /** Emails handed to the mail provider (one per recipient). */
  sent: number;
  /** Emails held by safe mode instead of being sent. */
  captured: number;
  message_ids: string[];
}

export interface CalendarAvailabilityQuery {
  /** YYYY-MM-DD, inclusive. */
  start_date: string;
  /** YYYY-MM-DD, inclusive; at most 14 days after start_date. */
  end_date: string;
  /** IANA time zone; default: the workspace's. */
  time_zone?: string;
}

export interface CalendarAttendee {
  name: string;
  email: string;
  time_zone: string;
  phone?: string;
}

export interface CalendarBooking {
  /** Slot start, ISO 8601 (one of the availability slots). */
  start: string;
  attendee: CalendarAttendee;
  notes?: string;
}

export interface CalendarBookingResult {
  uid: string;
  start: string;
}

/** Reference to another registry resource: "crm-lookup", "crm-lookup@^1.2.0" or { id, version }. */
export type ResourceRef = string | { id: string; version?: string };

/** Per-call information every service receives. */
export interface CallInfo {
  invocationId: string;
  traceId: string | undefined;
  taskId?: string | undefined;
  /** When the action must finish; services bound their calls by it. */
  deadline?: Date;
  /** Aborted when the action's deadline passes. */
  signal?: AbortSignal;
  /** Overrides the default Idempotency-Key (SPEC.md section 3.4). */
  idempotencyKey?: string;
}

/** Options accepted by every platform capability call. */
export interface CallOptions {
  /**
   * Idempotency-Key for this call. Default: derived from the task (or trace) id, the op and the request body, so
   * an approved re-run of a task does not repeat writes that already succeeded. Pass your own when two identical
   * writes in one task are really meant.
   */
  idempotencyKey?: string;
}

// ------------------------------------------------------------------ services (implemented by the gateway, mocks, fakes)

export interface KnowledgeClient {
  search(query: string, options: KnowledgeSearchOptions, call?: CallInfo): Promise<KnowledgeHit[]>;
  addDocument?(document: KnowledgeDocument, call: CallInfo): Promise<KnowledgeDocumentResult>;
  deleteDocument?(documentId: string, call: CallInfo): Promise<{ deleted: boolean }>;
}

export interface ResourceInvoker {
  invoke(ref: ResourceRef, action: string, input: unknown, call: CallInfo): Promise<unknown>;
}

export interface CrmClient {
  searchContacts(query: CrmContactSearch, call: CallInfo): Promise<CrmContact[]>;
  getContact(id: string, call: CallInfo): Promise<CrmContact>;
  upsertContacts(records: CrmContactRecord[], call: CallInfo): Promise<{ ids: string[] }>;
  createNote(note: CrmNote, call: CallInfo): Promise<{ note_id: string }>;
}

export interface EmailClient {
  send(message: EmailMessage, call: CallInfo): Promise<EmailSendResult>;
}

export interface CalendarClient {
  availability(query: CalendarAvailabilityQuery, call: CallInfo): Promise<string[]>;
  createBooking(booking: CalendarBooking, call: CallInfo): Promise<CalendarBookingResult>;
  cancelBooking(uid: string, reason: string | undefined, call: CallInfo): Promise<{ cancelled: boolean }>;
}

/** What the environment provides to actions (the platform runtime, the runner, test harnesses). */
export interface PlatformServices {
  knowledge?: KnowledgeClient;
  resources?: ResourceInvoker;
  crm?: CrmClient;
  email?: EmailClient;
  calendar?: CalendarClient;
}

// ------------------------------------------------------------------ the ctx capabilities

export interface KnowledgeCapability {
  /** Search the workspace knowledge base (needs knowledge.read). `options` may be just the limit. */
  search(query: string, options?: number | KnowledgeSearchOptions): Promise<KnowledgeHit[]>;
  /** Add a document to the workspace knowledge base (needs knowledge.write). */
  addDocument(document: KnowledgeDocument, options?: CallOptions): Promise<KnowledgeDocumentResult>;
  /** Delete a document this install added (needs knowledge.write). */
  deleteDocument(documentId: string, options?: CallOptions): Promise<{ deleted: boolean }>;
}

export interface CrmCapability {
  contacts: {
    /** Find contacts by email, phone or free text (needs crm.read). */
    search(query: CrmContactSearch, options?: CallOptions): Promise<CrmContact[]>;
    /** One contact by id (needs crm.read); NOT_FOUND if there is none. */
    get(id: string, options?: CallOptions): Promise<CrmContact>;
    /** Create or update contacts, matched on email then phone (needs crm.write; counted per record). */
    upsert(records: CrmContactRecord[], options?: CallOptions): Promise<{ ids: string[] }>;
  };
  notes: {
    /** Add a note to a contact (needs crm.write; counts one record). */
    create(note: CrmNote, options?: CallOptions): Promise<{ note_id: string }>;
  };
}

export interface EmailCapability {
  /** Send an email, one copy per recipient (needs email.send; counted per recipient in to + cc). */
  send(message: EmailMessage, options?: CallOptions): Promise<EmailSendResult>;
}

export interface CalendarCapability {
  /** Free slot start times between two dates, inclusive, at most 14 days (needs calendar.read). */
  availability(query: CalendarAvailabilityQuery, options?: CallOptions): Promise<string[]>;
  bookings: {
    /** Book a slot (needs calendar.write). */
    create(booking: CalendarBooking, options?: CallOptions): Promise<CalendarBookingResult>;
    /** Cancel a booking (needs calendar.write). */
    cancel(uid: string, reason?: string, options?: CallOptions): Promise<{ cancelled: boolean }>;
  };
}

export interface ResourcesCapability {
  /**
   * Invoke an action of a resource declared in dependencies.resources. The declared "<id>@<range>" is sent; the
   * dependency runs with its own permissions. Its output is untrusted data.
   */
  invoke<T = unknown>(ref: ResourceRef, action: string, input: unknown, options?: CallOptions): Promise<T>;
}

export interface PlatformCapabilities {
  knowledge: KnowledgeCapability;
  crm: CrmCapability;
  email: EmailCapability;
  calendar: CalendarCapability;
  resources: ResourcesCapability;
}

export interface CapabilitiesInit {
  services: PlatformServices;
  /** Permissions usable by the running action: declared by it AND granted (implied ones expanded). */
  usable: ReadonlySet<string>;
  /** dependencies.resources of the manifest, when known. Undefined: refs are sent as given. */
  dependencies?: ReadonlyArray<{ id: string; version: string }> | undefined;
  call: Omit<CallInfo, "idempotencyKey">;
}

function permissionDenied(message: string, details: Record<string, unknown>): TapaworkerError {
  return new TapaworkerError("PERMISSION_DENIED", message, { details });
}

/** Split "id@range" (or { id, version }) into its parts. */
export function parseResourceRef(ref: ResourceRef): { id: string; version?: string } {
  if (typeof ref !== "string") return ref.version === undefined ? { id: ref.id } : { id: ref.id, version: ref.version };
  const at = ref.indexOf("@");
  return at === -1 ? { id: ref } : { id: ref.slice(0, at), version: ref.slice(at + 1) };
}

function unavailable(what: string, hint: string): TapaworkerError {
  return new TapaworkerError("UPSTREAM_ERROR", `${what} is not available in this environment (${hint})`, { retryable: false });
}

const LOCAL_HINT = "on the platform it is provided by the gateway; locally use tapaworker.mocks.json or the @tapaworker/testing fakes";

/** Build the ctx capabilities over `services`, with the local permission checks. */
export function createCapabilities(init: CapabilitiesInit): PlatformCapabilities {
  const { services, usable } = init;
  const need = (permission: string, what: string): void => {
    if (!usable.has(permission)) {
      throw permissionDenied(
        `${what} needs the ${permission} permission: declare it on this action (and the resource) in tapaworker.resource.yaml, and the workspace must grant it`,
        { reason: "permission_not_granted", permission },
      );
    }
  };
  const info = (options?: CallOptions): CallInfo => ({ ...init.call, ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}) });
  const svc = <K extends keyof PlatformServices>(key: K, what: string): NonNullable<PlatformServices[K]> => {
    const s = services[key];
    if (!s) throw unavailable(what, LOCAL_HINT);
    return s as NonNullable<PlatformServices[K]>;
  };

  const knowledge: KnowledgeCapability = {
    async search(query, options) {
      need("knowledge.read", "ctx.knowledge.search");
      const opts: KnowledgeSearchOptions = typeof options === "number" ? { limit: options } : { ...(options ?? {}) };
      opts.limit ??= 5;
      return svc("knowledge", "ctx.knowledge.search").search(query, opts, info());
    },
    async addDocument(document, options) {
      need("knowledge.write", "ctx.knowledge.addDocument");
      const client = svc("knowledge", "ctx.knowledge.addDocument");
      if (!client.addDocument) throw unavailable("ctx.knowledge.addDocument", LOCAL_HINT);
      return client.addDocument(document, info(options));
    },
    async deleteDocument(documentId, options) {
      need("knowledge.write", "ctx.knowledge.deleteDocument");
      const client = svc("knowledge", "ctx.knowledge.deleteDocument");
      if (!client.deleteDocument) throw unavailable("ctx.knowledge.deleteDocument", LOCAL_HINT);
      return client.deleteDocument(documentId, info(options));
    },
  };

  const crm: CrmCapability = {
    contacts: {
      async search(query, options) {
        need("crm.read", "ctx.crm.contacts.search");
        return svc("crm", "ctx.crm").searchContacts({ ...query, limit: query.limit ?? 10 }, info(options));
      },
      async get(id, options) {
        need("crm.read", "ctx.crm.contacts.get");
        return svc("crm", "ctx.crm").getContact(id, info(options));
      },
      async upsert(records, options) {
        need("crm.write", "ctx.crm.contacts.upsert");
        return svc("crm", "ctx.crm").upsertContacts(records, info(options));
      },
    },
    notes: {
      async create(note, options) {
        need("crm.write", "ctx.crm.notes.create");
        return svc("crm", "ctx.crm").createNote(note, info(options));
      },
    },
  };

  const email: EmailCapability = {
    async send(message, options) {
      need("email.send", "ctx.email.send");
      return svc("email", "ctx.email").send(message, info(options));
    },
  };

  const calendar: CalendarCapability = {
    async availability(query, options) {
      need("calendar.read", "ctx.calendar.availability");
      return svc("calendar", "ctx.calendar").availability(query, info(options));
    },
    bookings: {
      async create(booking, options) {
        need("calendar.write", "ctx.calendar.bookings.create");
        return svc("calendar", "ctx.calendar").createBooking(booking, info(options));
      },
      async cancel(uid, reason, options) {
        need("calendar.write", "ctx.calendar.bookings.cancel");
        return svc("calendar", "ctx.calendar").cancelBooking(uid, reason, info(options));
      },
    },
  };

  const resources: ResourcesCapability = {
    async invoke<T>(ref: ResourceRef, action: string, input: unknown, options?: CallOptions): Promise<T> {
      const parsed = parseResourceRef(ref);
      let target: ResourceRef = ref;
      if (init.dependencies) {
        const dep = init.dependencies.find((d) => d.id === parsed.id);
        if (!dep) {
          throw permissionDenied(
            `ctx.resources.invoke: ${parsed.id} is not declared in dependencies.resources of tapaworker.resource.yaml`,
            { reason: "dependency_not_declared", resource: parsed.id },
          );
        }
        target = `${dep.id}@${dep.version}`; // the declared range is what was reviewed and installed
      }
      const invoker = services.resources;
      if (!invoker) throw new TapaworkerError("UPSTREAM_ERROR", `Resource invocation is not available here (${parsed.id}#${action}; ${LOCAL_HINT})`, { retryable: false });
      return (await invoker.invoke(target, action, input, info(options))) as T;
    },
  };

  return { knowledge, crm, email, calendar, resources };
}
