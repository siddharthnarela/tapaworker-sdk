/**
 * Spec 1.1 conformance: the platform fixtures (spec/conformance/platform/*.json) against the TypeScript gateway
 * client over a real socket, and the workflow template cases (spec/conformance/workflow/templates.json).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PLATFORM_BASE_URL,
  Redactor,
  createContext,
  createGatewayServices,
  isTapaworkerError,
  renderTemplates,
  type Context,
  type WorkflowScope,
} from "@tapaworker/resource-sdk";
import { conformanceDir, type ConformanceResult } from "./conformance.js";
import { startFakeGateway, type CannedResponse } from "./fake-gateway.js";

export interface PlatformFixture {
  name: string;
  description?: string;
  call: string;
  args: Record<string, unknown>;
  context: {
    invocation_id: string;
    task_id?: string | null;
    trace_id: string;
    granted: string[];
    declared: string[];
    dependencies?: Array<{ id: string; version: string }>;
  };
  gateway: CannedResponse;
  expect: {
    request: { op: string; body: unknown; idempotency_key: string; trace: string } | null;
    result?: unknown;
    error?: { code: string; retryable?: boolean; details?: Record<string, unknown> };
  };
  file: string;
}

export const CONFORMANCE_TOKEN = "tok_conformance";

export function loadPlatformFixtures(): PlatformFixture[] {
  const dir = join(conformanceDir(), "platform");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ ...(JSON.parse(readFileSync(join(dir, f), "utf8")) as Omit<PlatformFixture, "file">), file: join(dir, f) }));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Call the capability a fixture names, with wire-named args (spec/conformance/README.md). */
export async function callCapability(ctx: Context, call: string, a: Record<string, unknown>): Promise<unknown> {
  const s = (k: string) => a[k] as string;
  switch (call) {
    case "knowledge.search": {
      const opts: { limit?: number; filters?: Record<string, unknown> } = {};
      if (a.limit !== undefined) opts.limit = a.limit as number;
      if (a.filters !== undefined) opts.filters = a.filters as Record<string, unknown>;
      return ctx.knowledge.search(s("query"), opts);
    }
    case "knowledge.add_document":
      return ctx.knowledge.addDocument(a as never);
    case "knowledge.delete_document":
      return ctx.knowledge.deleteDocument(s("document_id"));
    case "crm.contacts.search":
      return ctx.crm.contacts.search(a as never);
    case "crm.contacts.get":
      return ctx.crm.contacts.get(s("id"));
    case "crm.contacts.upsert":
      return ctx.crm.contacts.upsert(a.records as never);
    case "crm.notes.create":
      return ctx.crm.notes.create(a as never);
    case "email.send":
      return ctx.email.send(a as never);
    case "calendar.availability":
      return ctx.calendar.availability(a as never);
    case "calendar.bookings.create":
      return ctx.calendar.bookings.create(a as never);
    case "calendar.bookings.cancel":
      return ctx.calendar.bookings.cancel(s("uid"), a.reason as string | undefined);
    case "resources.invoke":
      return ctx.resources.invoke(s("ref"), s("action"), a.input);
    default:
      throw new Error(`unknown capability ${call}`);
  }
}

/** Run every platform fixture against the TypeScript gateway client. */
export async function runPlatformConformance(options: { filter?: (f: PlatformFixture) => boolean } = {}): Promise<ConformanceResult[]> {
  const results: ConformanceResult[] = [];
  for (const f of loadPlatformFixtures().filter(options.filter ?? (() => true))) {
    const started = Date.now();
    const gw = await startFakeGateway({ token: CONFORMANCE_TOKEN, respond: () => f.gateway });
    const problems: string[] = [];
    try {
      const services = createGatewayServices({ url: PLATFORM_BASE_URL, proxyUrl: gw.proxyUrl, token: CONFORMANCE_TOKEN });
      const c = f.context;
      const controller = new AbortController();
      const ctx = createContext({
        invocationId: c.invocation_id,
        action: "conformance",
        wire: {
          workspace_id: "ws_conformance",
          worker_id: "wkr_conformance",
          permissions: c.granted,
          task_id: c.task_id ?? null,
          trace_id: c.trace_id,
          env: "local",
          locale: "en-IN",
          timezone: "Asia/Kolkata",
          deadline_ms: Date.now() + 30_000,
        } as never,
        actionPermissions: c.declared,
        networkAllow: [],
        config: {},
        secrets: {},
        deadline: new Date(Date.now() + 30_000),
        signal: controller.signal,
        redactor: new Redactor([]),
        logs: [],
        ...services,
        ...(c.dependencies ? { dependencies: c.dependencies } : {}),
        usage: {},
      });
      let result: unknown;
      let error: unknown;
      try {
        result = await callCapability(ctx, f.call, f.args);
      } catch (err) {
        error = err;
      }
      // The request the "proxy" received.
      if (f.expect.request === null) {
        if (gw.requests.length > 0) problems.push(`expected no request, the proxy received ${gw.requests.length}`);
      } else {
        const r = gw.requests[0];
        const exp = f.expect.request;
        if (gw.requests.length !== 1 || !r) problems.push(`expected exactly one request, got ${gw.requests.length}`);
        else {
          const expectedAuth = `Basic ${Buffer.from(`tw:${CONFORMANCE_TOKEN}`).toString("base64")}`;
          if (r.method !== "POST") problems.push(`method ${r.method}`);
          if (r.target !== `${PLATFORM_BASE_URL}/${exp.op}`) problems.push(`target ${r.target}, expected ${PLATFORM_BASE_URL}/${exp.op} (absolute form)`);
          if (r.headers["proxy-authorization"] !== expectedAuth) problems.push("Proxy-Authorization is not Basic tw:<token>");
          if (!String(r.headers["content-type"] ?? "").startsWith("application/json")) problems.push(`content-type ${String(r.headers["content-type"])}`);
          if (r.headers["content-length"] === undefined || r.headers["transfer-encoding"] !== undefined) problems.push("body must be sent with Content-Length, not chunked");
          if (!deepEqual(r.body, exp.body)) problems.push(`body ${r.text}, expected ${JSON.stringify(exp.body)}`);
          if (r.headers["idempotency-key"] !== exp.idempotency_key) problems.push(`Idempotency-Key ${String(r.headers["idempotency-key"])}, expected ${exp.idempotency_key}`);
          if (r.headers["x-tapaworker-trace"] !== exp.trace) problems.push(`X-Tapaworker-Trace ${String(r.headers["x-tapaworker-trace"])}`);
        }
      }
      if (f.expect.error) {
        if (!isTapaworkerError(error)) problems.push(`expected ${f.expect.error.code}, got ${error ? String(error) : `result ${JSON.stringify(result)}`}`);
        else {
          if (error.code !== f.expect.error.code) problems.push(`code ${error.code}, expected ${f.expect.error.code} (${error.message})`);
          if (f.expect.error.retryable !== undefined && error.retryable !== f.expect.error.retryable) problems.push(`retryable ${error.retryable}`);
          for (const [k, v] of Object.entries(f.expect.error.details ?? {})) {
            if (!deepEqual(error.details?.[k], v)) problems.push(`details.${k}: ${JSON.stringify(error.details?.[k])}, expected ${JSON.stringify(v)}`);
          }
        }
      } else if (error) problems.push(`unexpected error ${isTapaworkerError(error) ? `${error.code}: ${error.message}` : String(error)}`);
      else if (!deepEqual(result, f.expect.result)) problems.push(`result ${JSON.stringify(result)}, expected ${JSON.stringify(f.expect.result)}`);
    } catch (err) {
      problems.push(`harness failure: ${(err as Error).message}`);
    } finally {
      await gw.close();
    }
    results.push({ name: f.name, status: problems.length ? "failed" : "passed", message: problems.join("; "), durationMs: Date.now() - started });
  }
  return results;
}

export interface TemplateFixtures {
  description?: string;
  scope: { input: unknown; config: Record<string, unknown>; steps: Record<string, { status: "ok" | "error" | "skipped"; output?: unknown; error?: unknown }> };
  cases: Array<{ name: string; description?: string; with: unknown; expect: unknown }>;
}

export function loadTemplateFixtures(): TemplateFixtures | undefined {
  const file = join(conformanceDir(), "workflow", "templates.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as TemplateFixtures) : undefined;
}

/** Run the workflow template cases against a renderer (default: this SDK's renderTemplates). */
export function runWorkflowTemplateConformance(render: (value: unknown, scope: WorkflowScope) => unknown = renderTemplates): ConformanceResult[] {
  const fx = loadTemplateFixtures();
  if (!fx) return [];
  const scope = fx.scope as unknown as WorkflowScope;
  return fx.cases.map((c) => {
    let got: unknown;
    try {
      got = render(c.with, scope);
    } catch (err) {
      return { name: c.name, status: "failed" as const, message: `threw ${(err as Error).message}` };
    }
    const ok = deepEqual(got, c.expect);
    return { name: c.name, status: ok ? ("passed" as const) : ("failed" as const), message: ok ? "" : `got ${JSON.stringify(got)}, expected ${JSON.stringify(c.expect)}` };
  });
}
