/**
 * An in-process mock of the developer registry API, driven by spec/registry-api.yaml:
 *  - requests are routed by the spec's path templates and methods (an operation the spec lacks is a 404);
 *  - request bodies are validated against the spec's request schemas (422 validation_error otherwise);
 *  - every response the mock sends is validated against the spec's response schema for that status, and any
 *    mismatch is recorded in `violations` (tests assert it stays empty), so the mock cannot drift from the spec.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createRequire } from "node:module";
import { parse } from "yaml";

const require = createRequire(import.meta.url);
type Validate = ((data: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string }> | null };
type AjvLike = { addSchema(s: object): void; getSchema(ref: string): Validate | undefined };
const Ajv2020 = require("ajv/dist/2020").default as new (o: object) => AjvLike;
const addFormats = require("ajv-formats").default as (a: AjvLike) => void;

export const SPEC_FILE = join(__dirname, "..", "..", "..", "spec", "registry-api.yaml");

interface Operation {
  operationId: string;
  requestBody?: { content: Record<string, { schema: { $ref?: string } }> };
  responses: Record<string, { $ref?: string; content?: Record<string, { schema: { $ref?: string } }> }>;
}
export interface Spec {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown>; responses: Record<string, { content?: Record<string, { schema: { $ref?: string } }> }> };
}

export function loadSpec(): Spec {
  return parse(readFileSync(SPEC_FILE, "utf8")) as Spec;
}

export interface MockState {
  tokens: Map<string, { developer: string; scopes: string[] }>;
  developers: Map<string, { id: string; email: string; name: string; status: "active" | "suspended" }>;
  uploads: Map<string, { id: string; resource_id: string; version: string; size: number; sha256: string; developer: string; sig: string; stored?: Buffer; request_id?: string }>;
  submissions: Array<Record<string, unknown> & { id: string; developer: string; polls: number }>;
  versions: Array<Record<string, unknown> & { resource_id: string; version: string; state: string; owner: string }>;
  requests: Array<Record<string, unknown> & { id: string; status: string; claimant?: string }>;
}

export interface MockRegistry {
  url: string;
  state: MockState;
  /** Spec violations (response or request shape), plus protocol violations such as a token sent to the upload URL. */
  violations: string[];
  /** Every request: method, path and whether it carried a Bearer token. */
  log: Array<{ method: string; path: string; auth: boolean; apiHeader: string | undefined }>;
  /** Force answers for testing error handling: e.g. { "GET /v1/whoami": [426, {...}] }. */
  force: Map<string, [number, unknown, Record<string, string>?]>;
  close(): Promise<void>;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();
const id = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
const now = () => new Date().toISOString();

function err(code: string, message: string, hint?: string) {
  return { error: { code, message, ...(hint ? { hint } : {}) } };
}

export async function startMockRegistry(options: { token: string; scopes?: string[] } ): Promise<MockRegistry> {
  const spec = loadSpec();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  const defs = JSON.parse(JSON.stringify(spec.components.schemas).replaceAll("#/components/schemas/", "#/$defs/")) as Record<string, unknown>;
  ajv.addSchema({ $id: "registry", $defs: defs });
  const validator = (ref: string): Validate => {
    const name = ref.replace("#/components/schemas/", "");
    const v = ajv.getSchema(`registry#/$defs/${name}`);
    if (!v) throw new Error(`no schema ${ref}`);
    return v;
  };

  const routes = Object.entries(spec.paths).flatMap(([template, ops]) =>
    Object.entries(ops).map(([method, op]) => ({
      method: method.toUpperCase(),
      template,
      op,
      re: new RegExp("^" + template.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)") + "$"),
    })),
  );

  const state: MockState = {
    tokens: new Map([[options.token, { developer: "dev_alice01", scopes: options.scopes ?? ["registry:read", "registry:publish", "registry:yank", "requests:claim"] }]]),
    developers: new Map([
      ["dev_alice01", { id: "dev_alice01", email: "alice@example.com", name: "Alice", status: "active" }],
      ["dev_bob0001", { id: "dev_bob0001", email: "bob@example.com", name: "Bob", status: "active" }],
    ]),
    uploads: new Map(),
    submissions: [],
    versions: [
      { resource_id: "bob-tool", version: "1.0.0", state: "published", owner: "dev_bob0001", type: "tool", runtime: "node22", permissions: ["internet.read"], network_allow: ["api.example.com"], actions: [{ id: "lookup", description: "Look something up" }], published_at: "2026-11-30T10:00:00Z" },
    ],
    requests: [
      { id: "req_open1", title: "Weather lookup", spec_md: "Return the weather for a city.", criteria: ["handles unknown cities"], suggested_type: "tool", status: "open", created_at: "2026-11-30T09:00:00Z" },
    ],
  };
  const violations: string[] = [];
  const log: MockRegistry["log"] = [];
  const force: MockRegistry["force"] = new Map();
  let base = "";

  const send = (res: ServerResponse, route: (typeof routes)[number] | undefined, status: number, body: unknown, headers: Record<string, string> = {}) => {
    if (route) {
      const r = route.op.responses[String(status)];
      if (!r) violations.push(`${route.op.operationId}: status ${status} is not in the spec`);
      else {
        const content = r.$ref ? spec.components.responses[r.$ref.split("/").pop()!]?.content : r.content;
        const ref = content?.["application/json"]?.schema.$ref;
        if (ref) {
          const v = validator(ref);
          if (!v(body)) violations.push(`${route.op.operationId} ${status}: ${JSON.stringify(v.errors?.slice(0, 3))}`);
        }
      }
    }
    res.writeHead(status, { "content-type": "application/json", "x-tapaworker-api": "1", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };

  const view = (s: MockState["submissions"][number]) => {
    const { developer: _d, polls: _p, ...rest } = s;
    return rest;
  };
  const versionView = (v: MockState["versions"][number]) => {
    const { owner: _o, ...rest } = v;
    return rest;
  };
  const requestView = (r: MockState["requests"][number], dev: string) => {
    const { claimant, ...rest } = r;
    return { ...rest, claimed_by_you: claimant === dev };
  };

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", base);
    const path = url.pathname.replace(/^\/registry/, "");
    const auth = req.headers.authorization;
    log.push({ method: req.method ?? "", path, auth: Boolean(auth), apiHeader: req.headers["x-tapaworker-api"] as string | undefined });
    const match = routes.map((r) => ({ r, m: req.method === r.method ? r.re.exec(path) : null })).find((x) => x.m);
    if (!match) return send(res, undefined, 404, err("not_found", `No route ${req.method} ${path}`));
    const { r: route, m } = match;
    const p = (m!.groups ?? {}) as Record<string, string>;
    const forced = force.get(`${route.method} ${route.template}`);
    if (forced) return send(res, route, forced[0], forced[1], forced[2]);

    // Local upload route: no Bearer token, signed URL.
    if (route.op.operationId === "putUploadBlob") {
      if (auth) violations.push("the CLI sent its Bearer token to the upload URL");
      const up = state.uploads.get(p.upload_id!);
      if (!up || url.searchParams.get("sig") !== up.sig) return send(res, route, 403, err("forbidden", "bad signature"));
      const want = Buffer.from(up.sha256, "hex").toString("base64");
      if (req.headers["x-amz-checksum-sha256"] !== want) return send(res, route, 400, err("bad_request", "checksum header mismatch"));
      if (raw.length !== up.size || sha256(raw).toString("base64") !== want) return send(res, route, 400, err("bad_request", "body does not match the reservation"));
      up.stored = raw;
      res.writeHead(200);
      return res.end();
    }

    const apiHeader = req.headers["x-tapaworker-api"];
    if (apiHeader !== undefined && apiHeader !== "1") return send(res, route, 426, err("api_version_unsupported", "API version not supported", "Supported: 1"));
    const tok = auth?.startsWith("Bearer ") ? state.tokens.get(auth.slice(7)) : undefined;
    if (!tok) return send(res, route, 401, err("unauthorized", "Missing or invalid token"), { "www-authenticate": "Bearer" });
    const dev = tok.developer;
    const need = (scope: string) => {
      if (tok.scopes.includes(scope)) return false;
      send(res, route, 403, err("forbidden", `This token lacks the ${scope} scope`));
      return true;
    };

    let body: Record<string, unknown> = {};
    const reqSchema = route.op.requestBody?.content["application/json"]?.schema.$ref;
    if (reqSchema) {
      try {
        body = raw.length ? (JSON.parse(raw.toString("utf8")) as Record<string, unknown>) : {};
      } catch {
        return send(res, route, 400, err("bad_request", "Body is not JSON"));
      }
      const v = validator(reqSchema);
      if (!v(body)) {
        violations.push(`request ${route.op.operationId}: ${JSON.stringify(v.errors?.slice(0, 3))}`);
        return send(res, route, 422, err("validation_error", "Invalid body", JSON.stringify(v.errors?.[0])));
      }
    }

    const visible = (v: MockState["versions"][number]) => v.owner === dev || ["published", "deprecated", "yanked"].includes(v.state);
    switch (route.op.operationId) {
      case "whoami": {
        const d = state.developers.get(dev)!;
        return send(res, route, 200, { developer: d, token: { id: "twp_abcd1234", scopes: tok.scopes, expires_at: "2027-03-01T00:00:00Z" }, env: "dev", api_version: 1, limits: { max_artifact_bytes: 52428800, uploads_per_day: 20, uploads_remaining_today: 19 } });
      }
      case "createUpload": {
        if (need("registry:publish")) return;
        const rid = String(body.resource_id);
        const owner = state.versions.find((v) => v.resource_id === rid)?.owner;
        if (owner && owner !== dev) return send(res, route, 409, err("id_taken", `${rid} belongs to another developer`));
        if (state.versions.some((v) => v.resource_id === rid && v.version === body.version && v.state !== "validation_failed")) return send(res, route, 409, err("version_exists", `${rid}@${String(body.version)} already exists`));
        const up = { id: id("upl"), resource_id: rid, version: String(body.version), size: Number(body.size), sha256: String(body.sha256), developer: dev, sig: randomBytes(8).toString("hex"), ...(body.request_id ? { request_id: String(body.request_id) } : {}) };
        state.uploads.set(up.id, up);
        return send(res, route, 201, { upload_id: up.id, url: `${base}/v1/uploads/${up.id}/blob?sig=${up.sig}`, method: "PUT", headers: { "content-type": "application/gzip", "x-amz-checksum-sha256": Buffer.from(up.sha256, "hex").toString("base64") }, expires_at: new Date(Date.now() + 900_000).toISOString(), max_bytes: 52428800 });
      }
      case "createSubmission": {
        if (need("registry:publish")) return;
        const up = state.uploads.get(String(body.upload_id));
        if (!up || up.developer !== dev) return send(res, route, 404, err("not_found", "No such upload"));
        if (!up.stored) return send(res, route, 409, err("upload_incomplete", "The artifact was not uploaded"));
        const existing = state.submissions.find((s) => s.upload_id === up.id);
        if (existing) return send(res, route, 200, view(existing));
        const sub = { id: id("sub"), upload_id: up.id, resource_id: up.resource_id, version: up.version, state: "validating", developer: dev, polls: 0, request_id: (body.request_id as string | undefined) ?? up.request_id ?? null, notes: (body.notes as string | undefined) ?? null, created_at: now(), updated_at: now(), error: null, report: null, review: null };
        state.submissions.unshift(sub);
        state.versions.push({ resource_id: up.resource_id, version: up.version, state: "validating", owner: dev, submission_id: sub.id, created_at: now() });
        const { upload_id: _u, ...rest } = view(sub);
        return send(res, route, 201, rest);
      }
      case "listSubmissions": {
        if (need("registry:read")) return;
        const items = state.submissions.filter((s) => s.developer === dev && (!url.searchParams.get("resource_id") || s.resource_id === url.searchParams.get("resource_id")) && (!url.searchParams.get("version") || s.version === url.searchParams.get("version")));
        return send(res, route, 200, { items: items.slice(0, Number(url.searchParams.get("limit") ?? 20)).map((s) => { const { upload_id: _u, ...rest } = view(s); return rest; }), next_cursor: null });
      }
      case "getSubmission": {
        if (need("registry:read")) return;
        const s = state.submissions.find((x) => x.id === p.submission_id && x.developer === dev);
        if (!s) return send(res, route, 404, err("not_found", "No such submission"));
        s.polls += 1;
        if (s.state === "validating" && s.polls >= 2) {
          const bad = String(s.resource_id).startsWith("bad-");
          s.state = bad ? "validation_failed" : "in_review";
          s.updated_at = now();
          s.report = bad
            ? { result: "failed", summary: { passed: 3, failed: 1, warnings: 0, skipped: 0 }, checks: [{ section: "Conformance", name: "describe", status: "failed", message: "runner crashed", code: "conformance_failed" }] }
            : { result: "passed", summary: { passed: 4, failed: 0, warnings: 0, skipped: 0 }, checks: [{ section: "Conformance", name: "describe", status: "passed" }] };
          if (bad) s.error = { code: "conformance_failed", message: "The conformance suite failed" };
          const v = state.versions.find((x) => x.submission_id === s.id);
          if (v) v.state = String(s.state);
        }
        const { upload_id: _u, ...rest } = view(s);
        return send(res, route, 200, rest);
      }
      case "getResource": {
        if (need("registry:read")) return;
        const vs = state.versions.filter((v) => v.resource_id === p.resource_id && visible(v));
        if (!vs.length) return send(res, route, 404, err("not_found", "No such resource"));
        const published = vs.filter((v) => v.state === "published").map((v) => v.version).sort().reverse();
        return send(res, route, 200, { id: p.resource_id, name: p.resource_id, description: "A resource", type: "tool", owned_by_you: vs[0]!.owner === dev, owner: { developer_id: vs[0]!.owner, name: state.developers.get(vs[0]!.owner)?.name ?? "" }, latest_published: published[0] ?? null, latest_version: vs.map((v) => v.version).sort().reverse()[0] ?? null });
      }
      case "listVersions": {
        if (need("registry:read")) return;
        const vs = state.versions.filter((v) => v.resource_id === p.resource_id && visible(v));
        if (!vs.length) return send(res, route, 404, err("not_found", "No such resource"));
        return send(res, route, 200, { items: vs.map(versionView) });
      }
      case "getVersion": {
        if (need("registry:read")) return;
        const v = state.versions.find((x) => x.resource_id === p.resource_id && x.version === p.version && visible(x));
        if (!v) return send(res, route, 404, err("not_found", "No such version"));
        return send(res, route, 200, versionView(v));
      }
      case "yankVersion":
      case "deprecateVersion": {
        const yank = route.op.operationId === "yankVersion";
        if (need(yank ? "registry:yank" : "registry:publish")) return;
        const v = state.versions.find((x) => x.resource_id === p.resource_id && x.version === p.version && visible(x));
        if (!v) return send(res, route, 404, err("not_found", "No such version"));
        if (v.owner !== dev) return send(res, route, 403, err("forbidden", "You do not own this resource"));
        const allowed = yank ? ["approved", "published", "deprecated"] : ["published"];
        if (!allowed.includes(v.state)) return send(res, route, 409, err("invalid_state", `Cannot ${yank ? "yank" : "deprecate"} a ${v.state} version`));
        if (yank) Object.assign(v, { state: "yanked", yanked: { reason: body.reason, at: now() } });
        else Object.assign(v, { state: "deprecated", deprecated: { replacement: body.replacement ?? null, message: body.message ?? null, at: now() } });
        return send(res, route, 200, versionView(v));
      }
      case "search": {
        if (need("registry:read")) return;
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        if (!q) return send(res, route, 400, err("bad_request", "q is required"));
        const hits = state.versions.filter((v) => v.state === "published" && v.resource_id.includes(q.split(" ")[0]!));
        return send(res, route, 200, { items: hits.map((v) => ({ id: v.resource_id, version: v.version, name: v.resource_id, description: "A resource", type: "tool", score: 1 })) });
      }
      case "listRequests": {
        if (need("registry:read")) return;
        const mine = url.searchParams.get("status") === "mine";
        const items = state.requests.filter((r) => (mine ? r.claimant === dev : r.status === "open"));
        return send(res, route, 200, { items: items.map((r) => requestView(r, dev)), next_cursor: null });
      }
      case "getRequest": {
        if (need("registry:read")) return;
        const r = state.requests.find((x) => x.id === p.request_id && (x.status === "open" || x.claimant === dev));
        if (!r) return send(res, route, 404, err("not_found", "No such request"));
        return send(res, route, 200, requestView(r, dev));
      }
      case "claimRequest":
      case "releaseRequest": {
        if (need("requests:claim")) return;
        const r = state.requests.find((x) => x.id === p.request_id);
        if (!r) return send(res, route, 404, err("not_found", "No such request"));
        if (route.op.operationId === "claimRequest") {
          if (r.status !== "open" && r.claimant !== dev) return send(res, route, 409, err("request_unavailable", "Already claimed"));
          Object.assign(r, { status: "claimed", claimant: dev, claim_expires_at: new Date(Date.now() + 14 * 86_400_000).toISOString() });
        } else {
          if (r.claimant !== dev || r.status !== "claimed") return send(res, route, 409, err("request_unavailable", "You have not claimed it"));
          Object.assign(r, { status: "open", claimant: undefined, claim_expires_at: null });
        }
        return send(res, route, 200, requestView(r, dev));
      }
      default:
        violations.push(`mock has no handler for ${route.op.operationId}`);
        return send(res, undefined, 501, err("internal", "not implemented"));
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/registry`;
  return {
    url: base,
    state,
    violations,
    log,
    force,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
