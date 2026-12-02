/** Platform capabilities (SPEC.md 3.3/3.4): local permission checks, the gateway client, error mapping, fakes, mocks. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePlatform, runPlatformConformance, runWorkflowTemplateConformance, startFakeGateway, type FakeGateway } from "@tapaworker/testing";
import {
  FakePlatform,
  PLATFORM_BASE_URL,
  Resource,
  TapaworkerError,
  canonicalJson,
  createGatewayServices,
  idempotencyKey,
  parseGatewayResponse,
  z,
  type Context,
  type InvokeResponse,
} from "../src/index.js";
import { handleRequestText } from "../src/runner.js";
import { manifest, request } from "./helpers.js";

let gw: FakeGateway | undefined;
afterEach(async () => {
  await gw?.close();
  gw = undefined;
});

/** A resource with one action that runs `fn(ctx)` and returns {result}. */
function probe(fn: (ctx: Context) => Promise<unknown>, permissions: string[]) {
  const resource = Resource.create({
    actions: {
      probe: { description: "Calls a platform capability for the tests.", permissions, input: z.object({}).passthrough(), execute: async (_i, ctx) => ({ result: await fn(ctx) }) },
    },
  });
  const m = manifest({ permissions, actions: [{ id: "probe", permissions, input_schema: { type: "object" }, output_schema: { type: "object" } }], dependencies: { resources: [{ id: "crm-lookup", version: "^1.2.0" }] } });
  return { resource, m };
}

describe("local permission checks", () => {
  it("refuses a capability the action did not declare, before any request", async () => {
    gw = await startFakeGateway();
    const { resource, m } = probe((ctx) => ctx.email.send({ to: ["a@example.com"], subject: "s", text: "t" }), ["crm.read"]);
    const res = (await resource.invoke(request("probe", {}, { permissions: ["crm.read", "email.send"] }), { manifest: m, services: gw.services() })) as InvokeResponse;
    expect(res.error).toMatchObject({ code: "PERMISSION_DENIED", details: { reason: "permission_not_granted", permission: "email.send" } });
    expect(gw.requests).toHaveLength(0);
  });

  it("refuses an undeclared dependency and sends the declared range for a declared one", async () => {
    const fake = createFakePlatform();
    fake.resources.register("crm-lookup", "find_contact", (input: unknown) => ({ echoed: input }));
    gw = await startFakeGateway({ platform: fake });
    const { resource, m } = probe(async (ctx) => {
      await expect(ctx.resources.invoke("billing@^1.0.0", "run", {})).rejects.toMatchObject({ code: "PERMISSION_DENIED", details: { reason: "dependency_not_declared" } });
      return ctx.resources.invoke({ id: "crm-lookup", version: "^9.0.0" }, "find_contact", { phone: "1" });
    }, []);
    const res = (await resource.invoke(request("probe", {}), { manifest: m, services: gw.services() })) as InvokeResponse;
    expect(res.output).toEqual({ result: { echoed: { phone: "1" } } });
    expect(gw.requests.map((r) => r.body)).toEqual([{ ref: "crm-lookup@^1.2.0", action: "find_contact", input: { phone: "1" } }]);
  });

  it("step-5 refusals carry reason permission_not_granted too", async () => {
    const { resource, m } = probe(async () => null, ["email.send"]);
    const res = (await resource.invoke(request("probe", {}), { manifest: m })) as InvokeResponse;
    expect(res.error).toMatchObject({ code: "PERMISSION_DENIED", details: { reason: "permission_not_granted", missing: ["email.send"] } });
  });
});

describe("gateway client", () => {
  it("speaks absolute form to the proxy with Basic tw:<token>, never through the global fetch", async () => {
    gw = await startFakeGateway({ platform: createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com", firstname: "Asha" }] }) });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error("the global fetch must not be used"))) as typeof fetch;
    try {
      const { resource, m } = probe((ctx) => ctx.crm.contacts.search({ email: "asha@example.com" }), ["crm.read"]);
      const res = (await resource.invoke(request("probe", {}, { permissions: ["crm.read"] }), { manifest: m, services: gw.services() })) as InvokeResponse;
      expect(res.status).toBe("ok");
      expect((res.output as { result: Array<{ id: string }> }).result.map((c) => c.id)).toEqual(["c_1"]);
    } finally {
      globalThis.fetch = realFetch;
    }
    const r = gw.requests[0]!;
    expect(r.target).toBe(`${PLATFORM_BASE_URL}/crm/contacts/search`);
    expect(r.headers.host).toBe("platform.internal");
    expect(r.headers["proxy-authorization"]).toBe(`Basic ${Buffer.from(`tw:${gw.token}`).toString("base64")}`);
    expect(r.headers["x-tapaworker-trace"]).toBe("tr_1");
    expect(r.headers["idempotency-key"]).toBe(idempotencyKey({ invocationId: "inv_test", traceId: "tr_1" }, "crm/contacts/search", { email: "asha@example.com", limit: 10 }));
  });

  it("maps gateway errors with code, retryable and details.reason preserved", () => {
    const body = JSON.stringify({ ok: false, error: { code: "PERMISSION_DENIED", message: "over the limit", retryable: false, details: { reason: "approval_required", limit: 20, requested: 25 } } });
    expect(() => parseGatewayResponse(403, body)).toThrow(TapaworkerError);
    try {
      parseGatewayResponse(403, body);
    } catch (err) {
      expect((err as TapaworkerError).toJSON()).toEqual({ code: "PERMISSION_DENIED", message: "over the limit", retryable: false, details: { reason: "approval_required", limit: 20, requested: 25 } });
    }
    const codeOf = (status: number, text: string) => {
      try {
        parseGatewayResponse(status, text);
        return "ok";
      } catch (err) {
        return `${(err as TapaworkerError).code}:${(err as TapaworkerError).retryable}:${String((err as TapaworkerError).details?.reason ?? "")}`;
      }
    };
    expect(codeOf(407, "Proxy Authentication Required")).toBe("PERMISSION_DENIED:false:token_invalid");
    expect(codeOf(413, "too big")).toBe("INVALID_INPUT:false:");
    expect(codeOf(412, "")).toBe("CONFIG_MISSING:false:");
    expect(codeOf(504, "")).toBe("TIMEOUT:true:");
    expect(codeOf(503, "<html>")).toBe("UPSTREAM_ERROR:true:");
    expect(codeOf(200, "not json")).toBe("UPSTREAM_ERROR:true:");
    expect(codeOf(429, JSON.stringify({ ok: false, error: { code: "RATE_LIMITED", message: "x", retryable: true, details: { reason: "too_many_calls" } } }))).toBe("RATE_LIMITED:true:too_many_calls");
    expect(codeOf(500, JSON.stringify({ ok: false, error: { code: "WEIRD", message: "x", retryable: false } }))).toBe("UPSTREAM_ERROR:true:");
  });

  it("an unreachable proxy is a retryable UPSTREAM_ERROR; a hung one times out at the deadline", async () => {
    const services = createGatewayServices({ url: PLATFORM_BASE_URL, proxyUrl: "http://127.0.0.1:1", token: "t" });
    await expect(services.email.send({ to: ["a@example.com"], subject: "s", text: "t" }, { invocationId: "i", traceId: undefined })).rejects.toMatchObject({ code: "UPSTREAM_ERROR", retryable: true });
    const hung = createServer(() => undefined);
    await new Promise<void>((r) => hung.listen(0, "127.0.0.1", () => r()));
    try {
      const slow = createGatewayServices({ url: PLATFORM_BASE_URL, proxyUrl: `http://127.0.0.1:${(hung.address() as AddressInfo).port}`, token: "t" });
      await expect(slow.calendar.availability({ start_date: "2026-12-07", end_date: "2026-12-07" }, { invocationId: "i", traceId: undefined, deadline: new Date(Date.now() + 200) })).rejects.toMatchObject({ code: "TIMEOUT" });
    } finally {
      hung.closeAllConnections();
      await new Promise<void>((r) => hung.close(() => r()));
    }
  });

  it("canonical JSON sorts keys, drops whitespace and keeps non-ASCII", () => {
    expect(canonicalJson({ b: 1, a: [{ d: "₹", c: null }], e: true })).toBe('{"a":[{"c":null,"d":"₹"}],"b":1,"e":true}');
    expect(idempotencyKey({ invocationId: "inv", traceId: "tr", taskId: "task" }, "email/send", {})).toBe(idempotencyKey({ invocationId: "x", traceId: "y", taskId: "task" }, "email/send", {}));
    expect(idempotencyKey({ invocationId: "inv", traceId: "tr" }, "email/send", {})).not.toBe(idempotencyKey({ invocationId: "inv", traceId: "tr2" }, "email/send", {}));
  });
});

describe("fake platform", () => {
  it("applies limits (approval_required), safe mode, idempotent replay and CONFIG_MISSING", async () => {
    const fake = new FakePlatform({ safeMode: true, connected: { calendar: false } });
    const s = fake.services();
    const call = { invocationId: "inv", traceId: "tr", taskId: "task" };
    const many = Array.from({ length: 21 }, (_, i) => `p${i}@example.com`);
    await expect(s.email.send({ to: many, subject: "s", text: "t" }, call)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
      details: { reason: "approval_required", permission: "email.send", window: "call", limit: 20, requested: 21 },
    });
    const sent = await s.email.send({ to: ["a@example.com"], cc: ["ops@tapaworker.in"], subject: "s", text: "t" }, call);
    expect(sent).toMatchObject({ sent: 1, captured: 1 });
    const again = await s.email.send({ to: ["a@example.com"], cc: ["ops@tapaworker.in"], subject: "s", text: "t" }, call);
    expect(again).toEqual(sent);
    expect(fake.emails).toHaveLength(2);
    expect(fake.calls.at(-1)?.replayed).toBe(true);
    await expect(s.calendar.availability({ start_date: "2026-12-07", end_date: "2026-12-08" }, call)).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    await expect(s.email.send({ to: ["not-an-email"], subject: "s", text: "t" }, call)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const approved = new FakePlatform({ approved: true });
    await expect(approved.services().email.send({ to: many, subject: "s", text: "t" }, call)).resolves.toMatchObject({ sent: 21 });
  });

  it("the runner builds the fakes from tapaworker.mocks.json when env is local", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-mocks-"));
    writeFileSync(join(dir, "tapaworker.mocks.json"), JSON.stringify({ crm: { contacts: [{ id: "c_9", email: "asha@example.com", firstname: "Asha" }] } }));
    const entry = join(dir, "index.mjs");
    writeFileSync(entry, "export default globalThis.__twProbe;");
    const { resource, m } = probe((ctx) => ctx.crm.contacts.get("c_9"), ["crm.read"]);
    (globalThis as { __twProbe?: unknown }).__twProbe = resource;
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...m, runtime: { language: "typescript", version: "22", entry: "index.mjs" } }));
    const run = async (env: "local" | "prod") =>
      JSON.parse(JSON.stringify(await handleRequestText(JSON.stringify(request("probe", {}, { permissions: ["crm.read"], env })), { projectDir: dir, bundle: entry, manifestFile: join(dir, "manifest.json") }))) as InvokeResponse;
    expect((await run("local")).output).toMatchObject({ result: { id: "c_9", firstname: "Asha" } });
    expect((await run("prod")).error).toMatchObject({ code: "UPSTREAM_ERROR" }); // no mocks outside env local
  });
});

describe("spec 1.1 conformance", () => {
  it("passes every platform fixture over a real socket", async () => {
    const results = await runPlatformConformance();
    expect(results.length).toBeGreaterThanOrEqual(30);
    expect(results.filter((r) => r.status !== "passed")).toEqual([]);
  });
  it("renders every workflow template case", () => {
    const results = runWorkflowTemplateConformance();
    expect(results.length).toBeGreaterThan(20);
    expect(results.filter((r) => r.status !== "passed")).toEqual([]);
  });
});
