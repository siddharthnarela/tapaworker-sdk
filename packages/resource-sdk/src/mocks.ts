/**
 * Local stand-ins for platform services: `tapaworker.mocks.json` (used by `tapaworker dev` and the local runner when
 * env is "local"), a keyword knowledge base and mocked resource calls.
 */
import type { KnowledgeClient, KnowledgeHit, PlatformServices, ResourceInvoker } from "./capabilities.js";
import { TapaworkerError, isErrorCode } from "./errors.js";
import { FakePlatform, type FakeLimit } from "./fake-platform.js";

export const MOCKS_FILENAME = "tapaworker.mocks.json";

/**
 * The tapaworker.mocks.json format. Every section is optional:
 *
 * ```json
 * {
 *   "knowledge": [{"title": "Refunds", "text": "Refunds take 7 days."}],
 *   "resources": {"crm-lookup#find_contact": {"output": {"found": true}}},
 *   "crm": {"contacts": [{"id": "c_1", "email": "asha@example.com", "firstname": "Asha"}]},
 *   "calendar": {"slots": ["2026-12-07T04:30:00Z"]},
 *   "email": {"safe_mode": true},
 *   "platform": {"approved": false, "limits": {"email.send": {"per_call": 20, "per_day": 200}}}
 * }
 * ```
 */
export interface Mocks {
  knowledge?: Array<{ id?: string; text: string; title?: string; source?: string; metadata?: Record<string, unknown> }>;
  resources?: Record<string, { output?: unknown; error?: { code: string; message: string; retryable?: boolean; details?: Record<string, unknown> } }>;
  crm?: { contacts?: Array<Record<string, unknown>>; connected?: boolean };
  calendar?: { slots?: string[]; connected?: boolean };
  email?: { safe_mode?: boolean; connected?: boolean };
  platform?: { approved?: boolean; limits?: Partial<Record<"email.send" | "crm.write", FakeLimit>> };
}

/** A FakePlatform holding the mocks (knowledge, CRM contacts, calendar slots, resources). */
export function createMockPlatform(mocks: Mocks): FakePlatform {
  return new FakePlatform({
    ...(mocks.knowledge ? { knowledge: mocks.knowledge } : {}),
    ...(mocks.crm?.contacts ? { contacts: mocks.crm.contacts as Array<{ id?: string }> } : {}),
    ...(mocks.calendar?.slots ? { slots: mocks.calendar.slots } : {}),
    ...(mocks.resources ? { resources: mocks.resources } : {}),
    ...(mocks.platform?.limits ? { limits: mocks.platform.limits } : {}),
    approved: mocks.platform?.approved === true,
    safeMode: mocks.email?.safe_mode === true,
    connected: { crm: mocks.crm?.connected !== false, calendar: mocks.calendar?.connected !== false, email: mocks.email?.connected !== false },
  });
}

/** All platform services (`{ knowledge, resources, crm, email, calendar }`) from tapaworker.mocks.json content. */
export function createMockServices(mocks: Mocks): Required<PlatformServices> {
  return createMockPlatform(mocks).services();
}

/** A tiny keyword-scoring knowledge base for local development and tests. */
export function createMockKnowledge(docs: NonNullable<Mocks["knowledge"]>): KnowledgeClient {
  const tokenize = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return {
    async search(query, options) {
      const q = new Set(tokenize(query));
      const hits: KnowledgeHit[] = docs
        .map((d, i) => {
          const words = tokenize(`${d.title ?? ""} ${d.text}`);
          const matched = words.filter((w) => q.has(w)).length;
          const hit: KnowledgeHit = { id: d.id ?? `doc_${i + 1}`, text: d.text, score: words.length ? matched / Math.sqrt(words.length) : 0 };
          if (d.title !== undefined) hit.title = d.title;
          if (d.source !== undefined) hit.source = d.source;
          if (d.metadata !== undefined) hit.metadata = d.metadata;
          return hit;
        })
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score);
      return hits.slice(0, options.limit ?? 5);
    },
  };
}

/** Resolve other-resource calls from mocks keyed "<resource-id>#<action>". */
export function createMockResources(mocks: NonNullable<Mocks["resources"]>): ResourceInvoker {
  return {
    async invoke(ref, action) {
      const id = typeof ref === "string" ? (ref.split("@")[0] as string) : ref.id;
      const mock = mocks[`${id}#${action}`];
      if (!mock) throw new TapaworkerError("NOT_FOUND", `No mock for ${id}#${action} in ${MOCKS_FILENAME}`);
      if (mock.error) {
        throw new TapaworkerError(isErrorCode(mock.error.code) ? mock.error.code : "INTERNAL", mock.error.message, mock.error.retryable === undefined ? {} : { retryable: mock.error.retryable });
      }
      return mock.output ?? null;
    },
  };
}

