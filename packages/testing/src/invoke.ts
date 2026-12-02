/** In-process invocation helpers for unit tests of TypeScript resources. */
import { existsSync } from "node:fs";
import { loadProject, findProjectRoot, type ResolvedManifest } from "@tapaworker/manifest";
import {
  isResource,
  createMockKnowledge,
  createMockResources,
  FakePlatform,
  type CalendarClient,
  type CrmClient,
  type EmailClient,
  type FetchLike,
  type PlatformServices,
  type InvokeResponse,
  type KnowledgeClient,
  type Resource,
  type ResourceInvoker,
  type RuntimeManifest,
} from "@tapaworker/resource-sdk";

import { isFakePlatformKit, type FakePlatformKit } from "./fakes.js";
import { loadLocalSettings } from "./local-env.js";
import { buildRequest, type RequestOptions } from "./request.js";

export interface InvokeTestOptions extends RequestOptions {
  /**
   * The manifest to enforce: a project directory, a resolved manifest object, or false to run with only the
   * code's declarations. Default: the project found by walking up from process.cwd().
   */
  manifest?: string | ResolvedManifest | RuntimeManifest | false;
  /** Fake fetch for ctx.fetch (see createFakeFetch). Without it, real network calls are made. */
  fetch?: FetchLike;
  /** Knowledge documents or a client for ctx.knowledge.search. */
  knowledge?: KnowledgeClient | Array<{ id?: string; text: string; title?: string }>;
  /** Mocks for ctx.resources.invoke, keyed "<resource-id>#<action>", or a custom invoker. */
  resources?: ResourceInvoker | Record<string, { output?: unknown; error?: { code: string; message: string } }>;
  /**
   * A fake platform for ctx.crm, ctx.email, ctx.calendar, ctx.knowledge and ctx.resources (see createFakePlatform).
   * The individual options (knowledge, resources, crm, email, calendar) win over it.
   */
  platform?: FakePlatformKit | FakePlatform;
  /** Platform services, for example a fake gateway's `services()`. */
  services?: PlatformServices;
  crm?: CrmClient;
  email?: EmailClient;
  calendar?: CalendarClient;
  /** Load config.yaml / .env from the project (default false: tests should be explicit). */
  useLocalSettings?: boolean;
}

const projectCache = new Map<string, ResolvedManifest>();

function resolveManifestOption(opt: InvokeTestOptions["manifest"]): { manifest?: RuntimeManifest; dir?: string } {
  if (opt === false) return {};
  if (opt && typeof opt === "object") return { manifest: opt as RuntimeManifest };
  const dir = typeof opt === "string" ? opt : findProjectRoot(process.cwd());
  if (!dir) return {};
  if (!existsSync(dir)) throw new Error(`Project directory ${dir} does not exist`);
  let resolved = projectCache.get(dir);
  if (!resolved) {
    const project = loadProject(dir);
    if (!project.resolved) {
      const first = project.validation.errors[0];
      throw new Error(
        `tapaworker.resource.yaml is invalid (${project.validation.errors.length} error(s))` +
          (first ? `: ${first.message}${first.line ? ` (line ${first.line})` : ""}` : "") +
          `. Run "tapaworker validate".`,
      );
    }
    resolved = project.resolved;
    projectCache.set(dir, resolved);
  }
  return { manifest: resolved as unknown as RuntimeManifest, dir };
}

/**
 * Invoke an action in process, exactly as the runner would (manifest permissions, network policy, config,
 * schemas and timeouts all apply). Returns the protocol response.
 */
export async function invoke(resource: Resource | unknown, action: string, input: unknown, opts: InvokeTestOptions = {}): Promise<InvokeResponse> {
  if (!isResource(resource)) throw new TypeError("invoke() needs a Resource created with Resource.create()");
  const { manifest, dir } = resolveManifestOption(opts.manifest);
  const local = opts.useLocalSettings && dir && manifest ? loadLocalSettings(dir, manifest.configuration) : undefined;
  const permissions = opts.permissions ?? manifest?.permissions ?? [...new Set(resource.describe().flatMap((a) => a.permissions))];
  const request = buildRequest(action, input, {
    ...opts,
    permissions,
    resource: opts.resource ?? (manifest ? { id: manifest.id, version: manifest.version } : { id: resource.id ?? "local-resource", version: "0.0.0" }),
    config: { ...(local?.config ?? {}), ...(opts.config ?? {}) },
    secrets: { ...(local?.secrets ?? {}), ...(opts.secrets ?? {}) },
  });
  const knowledge = Array.isArray(opts.knowledge) ? createMockKnowledge(opts.knowledge) : opts.knowledge;
  const resources =
    opts.resources && typeof (opts.resources as ResourceInvoker).invoke === "function"
      ? (opts.resources as ResourceInvoker)
      : opts.resources
        ? createMockResources(opts.resources as Record<string, { output?: unknown }>)
        : undefined;
  const platform = isFakePlatformKit(opts.platform) ? opts.platform.services() : opts.platform instanceof FakePlatform ? opts.platform.services() : {};
  const services: PlatformServices = { ...platform, ...(opts.services ?? {}) };
  return resource.invoke(request, {
    ...(manifest ? { manifest } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    services,
    ...(knowledge ? { knowledge } : {}),
    ...(resources ? { resources } : {}),
    ...(opts.crm ? { crm: opts.crm } : {}),
    ...(opts.email ? { email: opts.email } : {}),
    ...(opts.calendar ? { calendar: opts.calendar } : {}),
  });
}

/** Like `invoke`, but returns the output and throws a readable error if the status is not ok. */
export async function invokeOk<T = unknown>(resource: Resource | unknown, action: string, input: unknown, opts: InvokeTestOptions = {}): Promise<T> {
  const res = await invoke(resource, action, input, opts);
  if (res.status !== "ok") {
    const e = res.error;
    throw new Error(`Expected ${action} to succeed, got ${e?.code}: ${e?.message}${e?.details ? ` ${JSON.stringify(e.details)}` : ""}`);
  }
  return res.output as T;
}

/** Invoke and return the error body; throws if the call succeeded. */
export async function invokeError(resource: Resource | unknown, action: string, input: unknown, opts: InvokeTestOptions = {}) {
  const res = await invoke(resource, action, input, opts);
  if (res.status !== "error" || !res.error) throw new Error(`Expected ${action} to fail, but it returned ${JSON.stringify(res.output)}`);
  return res.error;
}
