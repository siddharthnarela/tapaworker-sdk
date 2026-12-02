/**
 * Local runner protocol (SPEC.md section 4): one JSON request in, one JSON response out.
 * Used by `tapaworker-runner`, the CLI (dev, test, conformance) and the platform's Node.js runtime.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PlatformServices } from "./capabilities.js";
import type { FakePlatform } from "./fake-platform.js";
import { createMockPlatform, type Mocks } from "./mocks.js";
import type { RuntimeManifest } from "./manifest-types.js";
import { DESCRIBE_PROTOCOL, INVOKE_PROTOCOL, type DescribeResponse, type InvokeResponse } from "./protocol.js";
import { isResource, type Resource } from "./resource.js";
import { SDK_NAME, SDK_VERSION } from "./version.js";

export { MOCKS_FILENAME } from "./mocks.js";
export { createGatewayServices, type GatewayOptions } from "./platform.js";
import { MOCKS_FILENAME } from "./mocks.js";

export interface RunnerOptions {
  /** Project root (the directory with tapaworker.resource.yaml, or an artifact's code/ directory). */
  projectDir: string;
  /** A pre-built JS bundle of the entry module (the CLI builds one with esbuild). */
  bundle?: string;
  /** A resolved manifest JSON file (an artifact's manifest.json). Default: read the project's YAML manifest. */
  manifestFile?: string;
  /** Local mocks (knowledge docs, other resources). Default: <project>/tapaworker.mocks.json, used only when env is local. */
  mocksFile?: string;
  /**
   * Platform services for this request (the runtime bootstrap passes `createGatewayServices(...)`). They take
   * precedence over the mocks.
   */
  services?: PlatformServices;
}

type ManifestLoad =
  | { ok: true; manifest: RuntimeManifest & Record<string, unknown> }
  | { ok: false; message: string; details: Record<string, unknown> };

async function loadManifest(opts: RunnerOptions): Promise<ManifestLoad> {
  if (opts.manifestFile) {
    try {
      const m = JSON.parse(readFileSync(resolve(opts.manifestFile), "utf8")) as RuntimeManifest & Record<string, unknown>;
      delete m.artifact;
      return { ok: true, manifest: m };
    } catch (err) {
      return { ok: false, message: `Cannot read manifest ${opts.manifestFile}: ${(err as Error).message}`, details: {} };
    }
  }
  const { loadProject } = await import("@tapaworker/manifest");
  let project;
  try {
    project = loadProject(opts.projectDir);
  } catch (err) {
    return { ok: false, message: (err as Error).message, details: {} };
  }
  if (!project.resolved) {
    return {
      ok: false,
      message: `tapaworker.resource.yaml is invalid (${project.validation.errors.length} error(s)); run "tapaworker validate"`,
      details: {
        issues: project.validation.errors.map((e) => ({ code: e.code, path: e.path, message: e.message, line: e.line, file: e.file })),
      },
    };
  }
  return { ok: true, manifest: project.resolved as unknown as RuntimeManifest & Record<string, unknown> };
}

/** Compile a TypeScript entry on the fly (needs the optional esbuild dependency). */
async function compileEntry(entryPath: string, projectDir: string): Promise<string> {
  type EsbuildLike = { build(options: Record<string, unknown>): Promise<unknown> };
  let esbuild: EsbuildLike;
  try {
    const specifier = "esbuild"; // optional dependency; not needed when a bundle is supplied
    esbuild = (await import(specifier)) as EsbuildLike;
  } catch {
    throw new Error(
      `Cannot load ${entryPath}: TypeScript entries need a build. Run "tapaworker build", pass --bundle, or install esbuild.`,
    );
  }
  const hash = createHash("sha256").update(entryPath).digest("hex").slice(0, 12);
  const outDir = join(tmpdir(), "tapaworker-runner");
  mkdirSync(outDir, { recursive: true });
  const outfile = join(outDir, `${hash}-${Date.now()}.mjs`);
  await esbuild.build({
    entryPoints: [entryPath],
    absWorkingDir: projectDir,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    outfile,
    logLevel: "silent",
    sourcemap: "inline",
    banner: { js: "import { createRequire as __twCreateRequire } from 'node:module'; const require = __twCreateRequire(import.meta.url);" },
  });
  return outfile;
}

/** Import the entry module and return its exported Resource. */
export async function loadResource(opts: RunnerOptions, manifest: RuntimeManifest & Record<string, unknown>): Promise<Resource> {
  const runtime = (manifest.runtime ?? {}) as { entry?: string; export?: string };
  let file: string;
  if (opts.bundle) file = resolve(opts.bundle);
  else {
    if (!runtime.entry) throw new Error("The manifest has no runtime.entry");
    const entry = isAbsolute(runtime.entry) ? runtime.entry : join(opts.projectDir, runtime.entry);
    if (!existsSync(entry)) throw new Error(`Entry module ${runtime.entry} not found`);
    const ext = extname(entry);
    file = ext === ".ts" || ext === ".mts" ? await compileEntry(entry, opts.projectDir) : entry;
  }
  const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  const name = runtime.export ?? "default";
  let exported = mod[name];
  // A CommonJS-style bundle may nest the default export.
  if (!isResource(exported) && name === "default" && exported && typeof exported === "object") {
    exported = (exported as Record<string, unknown>).default;
  }
  if (!isResource(exported)) {
    throw new Error(`${runtime.entry ?? file} does not export a Resource as "${name}". Export the result of Resource.create({...}).`);
  }
  return exported;
}

function loadMocks(opts: RunnerOptions): Mocks | undefined {
  const file = opts.mocksFile ?? join(opts.projectDir, MOCKS_FILENAME);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Mocks;
  } catch (err) {
    process.stderr.write(`tapaworker-runner: ignoring ${file}: ${(err as Error).message}\n`);
    return undefined;
  }
}

function errorResponse(invocationId: string, code: "INVALID_INPUT" | "INTERNAL", message: string, details?: Record<string, unknown>): InvokeResponse {
  const res: InvokeResponse = {
    protocol: INVOKE_PROTOCOL,
    invocation_id: invocationId,
    status: "error",
    error: { code, message, retryable: false, ...(details ? { details } : {}) },
    logs: [],
    metrics: { duration_ms: 0 },
  };
  return res;
}

/** Handle one raw request text; always returns a response object (never throws). */
export async function handleRequestText(text: string, opts: RunnerOptions): Promise<InvokeResponse | DescribeResponse> {
  let request: unknown;
  try {
    request = JSON.parse(text);
  } catch (err) {
    return errorResponse("unknown", "INVALID_INPUT", `Request is not valid JSON: ${(err as Error).message}`);
  }
  const protocol = (request as { protocol?: unknown } | null)?.protocol;
  const invocationId =
    typeof (request as { invocation_id?: unknown } | null)?.invocation_id === "string" && (request as { invocation_id: string }).invocation_id
      ? (request as { invocation_id: string }).invocation_id
      : "unknown";

  const loaded = await loadManifest(opts);
  const sdk = { language: "typescript" as const, name: SDK_NAME, version: SDK_VERSION };

  if (protocol === DESCRIBE_PROTOCOL) {
    if (!loaded.ok) return { protocol: DESCRIBE_PROTOCOL, status: "error", error: { code: "MANIFEST_INVALID", message: loaded.message, details: loaded.details } };
    const manifest = loaded.manifest;
    const actions = manifest.actions ?? [];
    if (!manifest.runtime) return { protocol: DESCRIBE_PROTOCOL, status: "ok", manifest, sdk };
    let resource: Resource;
    try {
      resource = await loadResource(opts, manifest);
    } catch (err) {
      return { protocol: DESCRIBE_PROTOCOL, status: "error", error: { code: "LOAD_FAILED", message: (err as Error).message } };
    }
    const handlers = new Set(resource.actionIds);
    const exempt = (id: string) => manifest.type === "workflow" && id === "run";
    const missing = actions.map((a) => a.id).filter((id) => !handlers.has(id) && !exempt(id));
    const extra = [...handlers].filter((id) => !actions.some((a) => a.id === id));
    if (missing.length > 0 || extra.length > 0) {
      const parts = [];
      if (missing.length) parts.push(`no handler for: ${missing.join(", ")}`);
      if (extra.length) parts.push(`handlers not in the manifest: ${extra.join(", ")}`);
      return {
        protocol: DESCRIBE_PROTOCOL,
        status: "error",
        error: { code: "HANDLER_MISMATCH", message: `Actions in the manifest and the code differ (${parts.join("; ")})`, details: { missing, extra } },
      };
    }
    return { protocol: DESCRIBE_PROTOCOL, status: "ok", manifest, sdk, "x-handlers": resource.describe() };
  }

  if (!loaded.ok) return errorResponse(invocationId, "INTERNAL", `The resource cannot run: ${loaded.message}`, loaded.details);
  let resource: Resource;
  try {
    resource = await loadResource(opts, loaded.manifest);
  } catch (err) {
    return errorResponse(invocationId, "INTERNAL", `The resource failed to load: ${(err as Error).message}`);
  }
  const env = (request as { context?: { env?: unknown } } | null)?.context?.env;
  const mocks = env === "local" ? loadMocks(opts) : undefined;
  const fake = mocks ? createMockPlatform(mocks) : undefined;
  const services: PlatformServices = { ...(fake ? fake.services() : {}), ...(opts.services ?? {}) };
  const response = await resource.invoke(request, { manifest: loaded.manifest, echoLogs: true, services });
  if (fake) reportMockActivity(fake);
  return response;
}

/** Tell the developer what the mocked platform did (nothing leaves the machine). */
function reportMockActivity(fake: FakePlatform): void {
  for (const e of fake.emails) {
    process.stderr.write(`[${MOCKS_FILENAME}] email ${e.captured ? "captured by safe mode" : "accepted (not really sent)"}: ${e.kind} ${e.to}, subject ${JSON.stringify(e.subject)}\n`);
  }
  for (const c of fake.calls.filter((x) => x.op !== "email/send")) {
    process.stderr.write(`[${MOCKS_FILENAME}] ${c.op}: ${c.outcome}${c.replayed ? " (idempotent replay)" : ""}\n`);
  }
}

/**
 * Run the runner on this process's stdin/stdout. Anything the resource prints to stdout is moved to stderr so
 * stdout carries exactly one JSON document.
 */
export async function runStdio(opts: RunnerOptions): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");

  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) =>
    (process.stderr.write as (...a: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
  const response = await handleRequestText(text, opts);
  process.stdout.write = realWrite;
  await new Promise<void>((done) => realWrite(JSON.stringify(response) + "\n", () => done()));
}
