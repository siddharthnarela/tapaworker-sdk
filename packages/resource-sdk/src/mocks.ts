/** Local stand-ins for platform services: a keyword knowledge base and mocked resource calls. */
import type { KnowledgeClient, KnowledgeHit, ResourceInvoker } from "./context.js";
import { TapaworkerError, isErrorCode } from "./errors.js";

export const MOCKS_FILENAME = "tapaworker.mocks.json";

export interface Mocks {
  knowledge?: Array<{ id?: string; text: string; title?: string; source?: string; metadata?: Record<string, unknown> }>;
  resources?: Record<string, { output?: unknown; error?: { code: string; message: string; retryable?: boolean } }>;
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

