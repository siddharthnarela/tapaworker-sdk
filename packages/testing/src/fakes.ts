/**
 * Fakes for the platform capabilities (ctx.crm, ctx.email, ctx.calendar, ctx.knowledge writes, ctx.resources):
 * typed views over one in-memory FakePlatform that applies the gateway's request rules, limits and safe mode.
 *
 * ```ts
 * const fake = createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com", firstname: "Asha" }] });
 * const out = await invokeOk(resource, "follow_up", { email: "asha@example.com" }, { platform: fake });
 * expect(fake.email.sent).toHaveLength(1);
 * ```
 */
import {
  FakePlatform,
  type CrmContact,
  type FakeBooking,
  type FakeCall,
  type FakeEmailRecord,
  type FakeKnowledgeDoc,
  type FakePlatformOptions,
  type FakeResourceMock,
  type PlatformServices,
} from "@tapaworker/resource-sdk";

abstract class View {
  constructor(readonly platform: FakePlatform) {}
  protected callsFor(prefix: string): FakeCall[] {
    return this.platform.calls.filter((c) => c.op.startsWith(prefix));
  }
}

/** The fake CRM: contacts, notes and every crm/* call. */
export class FakeCRM extends View {
  get contacts(): CrmContact[] {
    return this.platform.contacts;
  }
  get notes(): Array<{ note_id: string; contact_id: string; body: string }> {
    return this.platform.notes;
  }
  get calls(): FakeCall[] {
    return this.callsFor("crm/");
  }
  /** Add a contact; returns it with its id. */
  addContact(contact: Partial<CrmContact>): CrmContact {
    const c: CrmContact = { email: null, phone: null, firstname: null, lastname: null, company: null, ...contact, id: contact.id ?? `c_seed_${this.platform.contacts.length + 1}` };
    this.platform.contacts.push(c);
    return c;
  }
  /** Simulate a workspace without a connected CRM (CONFIG_MISSING). */
  disconnect(): void {
    this.platform.options = { ...this.platform.options, connected: { ...this.platform.options.connected, crm: false } };
  }
}

/** The fake mail sender: one record per recipient copy. */
export class FakeEmail extends View {
  /** Every email copy, sent or captured. */
  get outbox(): FakeEmailRecord[] {
    return this.platform.emails;
  }
  /** Copies that were "sent" (not held by safe mode). */
  get sent(): FakeEmailRecord[] {
    return this.platform.emails.filter((e) => !e.captured);
  }
  /** Copies held by safe mode. */
  get captured(): FakeEmailRecord[] {
    return this.platform.emails.filter((e) => e.captured);
  }
  get calls(): FakeCall[] {
    return this.callsFor("email/");
  }
}

/** The fake calendar: free slots and bookings. */
export class FakeCalendar extends View {
  get slots(): string[] {
    return this.platform.slots;
  }
  get bookings(): FakeBooking[] {
    return this.platform.bookings;
  }
  get calls(): FakeCall[] {
    return this.callsFor("calendar/");
  }
  addSlots(...slots: string[]): void {
    this.platform.slots.push(...slots);
  }
}

/** The fake knowledge base, including documents the resource added (knowledge.write). */
export class FakeKnowledgeBase extends View {
  get documents(): Array<FakeKnowledgeDoc & { id: string; added: boolean }> {
    return this.platform.knowledgeDocs;
  }
  /** Documents added through ctx.knowledge.addDocument. */
  get added(): Array<FakeKnowledgeDoc & { id: string; added: boolean }> {
    return this.platform.knowledgeDocs.filter((d) => d.added);
  }
  get calls(): FakeCall[] {
    return this.callsFor("knowledge/");
  }
  add(doc: FakeKnowledgeDoc): void {
    this.platform.knowledgeDocs.push({ ...doc, id: doc.id ?? `doc_seed_${this.platform.knowledgeDocs.length + 1}`, added: false });
  }
}

/** Other registry resources for ctx.resources.invoke, keyed by id and action. */
export class FakeResourceRegistry extends View {
  get calls(): FakeCall[] {
    return this.callsFor("resources/");
  }
  /** Answer `<id>#<action>` with a fixed output, an error or a function of the input. */
  register(id: string, action: string, mock: FakeResourceMock | unknown): void {
    const isMock = typeof mock === "function" || (mock !== null && typeof mock === "object" && ("output" in mock || "error" in mock));
    this.platform.resources[`${id}#${action}`] = isMock ? (mock as FakeResourceMock) : { output: mock };
  }
}

export interface FakePlatformKit {
  platform: FakePlatform;
  crm: FakeCRM;
  email: FakeEmail;
  calendar: FakeCalendar;
  knowledge: FakeKnowledgeBase;
  resources: FakeResourceRegistry;
  /** The services to pass as `invoke(..., { platform })` or InvokeOptions.services. */
  services(): Required<PlatformServices>;
}

/** One fake platform with typed views. Options: contacts, slots, knowledge, resources, limits, approved, safeMode, connected. */
export function createFakePlatform(options: FakePlatformOptions = {}): FakePlatformKit {
  const platform = new FakePlatform(options);
  return {
    platform,
    crm: new FakeCRM(platform),
    email: new FakeEmail(platform),
    calendar: new FakeCalendar(platform),
    knowledge: new FakeKnowledgeBase(platform),
    resources: new FakeResourceRegistry(platform),
    services: () => platform.services(),
  };
}

export function isFakePlatformKit(value: unknown): value is FakePlatformKit {
  return typeof value === "object" && value !== null && (value as FakePlatformKit).platform instanceof FakePlatform && typeof (value as FakePlatformKit).services === "function";
}
