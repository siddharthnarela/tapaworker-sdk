import { describe, expect, expectTypeOf, it } from "vitest";
import { Resource, TapaworkerError, errors, jsonSchema, z, type ActionInput, type ActionOutput } from "../src/index.js";
import { manifest, request } from "./helpers.js";

const res = Resource.create({
  id: "test-resource",
  actions: {
    greet: {
      description: "Greets someone",
      input: z.object({ name: z.string().min(1), times: z.number().int().default(1) }),
      output: z.object({ message: z.string() }),
      execute(input, ctx) {
        expectTypeOf(input).toEqualTypeOf<{ name: string; times: number }>();
        ctx.logger.info("greeting", { name: input.name });
        return { message: `Hi ${input.name}`.repeat(input.times) };
      },
    },
    raw: {
      description: "Raw JSON Schema with a declared type",
      input: jsonSchema<{ n: number }>({ type: "object", properties: { n: { type: "integer" } }, required: ["n"] }),
      execute: (input) => ({ doubled: input.n * 2 }),
    },
    secret: {
      description: "Uses a secret",
      execute(_i, ctx) {
        const key = ctx.secrets.require("api_key");
        ctx.logger.info(`key is ${key}`, { key, nested: { token: "abc12345" } });
        return { echo: `key=${key}` };
      },
    },
    boom: { description: "Throws", execute: () => { throw new Error("kaboom secret-value-9"); } },
    fail: { description: "Fails cleanly", execute: () => { throw errors.rateLimited("slow down"); } },
    bad: { description: "Bad output", output: z.object({ ok: z.boolean() }), execute: () => ({ ok: "yes" }) as never },
    slow: {
      description: "Sleeps",
      async execute(_i, ctx) {
        await new Promise((r) => setTimeout(r, 2000));
        return { remaining: ctx.remainingMs() };
      },
    },
  },
});

describe("Resource.create", () => {
  it("infers input and output types", () => {
    expectTypeOf<ActionInput<typeof res, "greet">>().toEqualTypeOf<{ name: string; times?: number | undefined }>();
    expectTypeOf<ActionOutput<typeof res, "greet">>().toEqualTypeOf<{ message: string }>();
  });

  it("rejects bad action ids and missing execute", () => {
    expect(() => Resource.create({ actions: { "Bad-Id": { description: "x", execute: () => 1 } } as never })).toThrow(/snake_case/);
    expect(() => Resource.create({ actions: { a: { description: "x" } } as never })).toThrow(/execute/);
  });

  it("describes handlers with JSON Schema from zod", () => {
    const d = res.describe().find((a) => a.id === "greet")!;
    expect(d.input_schema).toMatchObject({ type: "object", properties: { name: { type: "string", minLength: 1 } }, required: ["name"] });
  });
});

describe("invoke processing order (SPEC 3.1)", () => {
  it("runs an action and returns logs and metrics", async () => {
    const r = await res.invoke(request("greet", { name: "Asha" }));
    expect(r.status).toBe("ok");
    expect(r.output).toEqual({ message: "Hi Asha" });
    expect(r.logs[0]).toMatchObject({ level: "info", message: "greeting", fields: { name: "Asha" } });
    expect(r.metrics.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("rejects malformed requests with INVALID_INPUT and invocation_id unknown", async () => {
    const r = await res.invoke({ protocol: "tapaworker.invoke/9" });
    expect(r).toMatchObject({ status: "error", invocation_id: "unknown", error: { code: "INVALID_INPUT", retryable: false } });
  });

  it("checks resource id, then action, then permissions, then config, then input", async () => {
    const m = manifest({
      actions: [{ id: "greet", permissions: ["crm.read"] }],
      permissions: ["crm.read"],
      configuration: { required: [{ key: "region" }, { key: "api_key", secret: true }] },
    });
    const wrongResource = request("nope", "bad", { resource: { id: "other-resource", version: "1" } });
    expect((await res.invoke(wrongResource, { manifest: m })).error?.code).toBe("NOT_FOUND");
    expect((await res.invoke(request("nope", "bad"), { manifest: m })).error?.code).toBe("NOT_FOUND");
    expect((await res.invoke(request("greet", "bad"), { manifest: m })).error?.code).toBe("PERMISSION_DENIED");
    const cfgMissing = await res.invoke(request("greet", "bad", { permissions: ["crm.write"], config: { region: "" } }), { manifest: m });
    expect(cfgMissing.error).toMatchObject({ code: "CONFIG_MISSING", details: { keys: ["region", "api_key"] } });
    const badInput = await res.invoke(request("greet", "bad", { permissions: ["crm.read"], config: { region: "in" }, secrets: { api_key: "k123" } }), { manifest: m });
    expect(badInput.error?.code).toBe("INVALID_INPUT");
    expect(badInput.error?.details?.errors).toBeInstanceOf(Array);
  });

  it("implied permissions count as granted", async () => {
    const m = manifest({ actions: [{ id: "greet", permissions: ["crm.read"] }] });
    const r = await res.invoke(request("greet", { name: "A" }, { permissions: ["crm.write"] }), { manifest: m });
    expect(r.status).toBe("ok");
  });

  it("validates raw JSON Schema without injecting defaults or checking formats", async () => {
    expect((await res.invoke(request("raw", { n: 2 }))).output).toEqual({ doubled: 4 });
    expect((await res.invoke(request("raw", { n: "2" }))).error?.code).toBe("INVALID_INPUT");
  });

  it("returns INVALID_OUTPUT for output that breaks the schema", async () => {
    expect((await res.invoke(request("bad", {}))).error?.code).toBe("INVALID_OUTPUT");
  });

  it("maps TapaworkerError codes and keeps retryable defaults", async () => {
    expect((await res.invoke(request("fail", {}))).error).toEqual({ code: "RATE_LIMITED", message: "slow down", retryable: true });
  });

  it("turns unknown errors into a generic INTERNAL; details only in env local, redacted", async () => {
    const prod = await res.invoke(request("boom", {}, { secrets: { api_key: "secret-value-9" } }));
    expect(prod.error).toEqual({ code: "INTERNAL", message: "The resource failed with an unexpected error", retryable: false });
    const local = await res.invoke(request("boom", {}, { env: "local", secrets: { api_key: "secret-value-9" } }));
    expect(local.error?.details).toEqual({ type: "Error", message: "kaboom [REDACTED]" });
    expect(JSON.stringify(local)).not.toContain("secret-value-9");
  });

  it("redacts secrets in logs, fields and output", async () => {
    const r = await res.invoke(request("secret", {}, { secrets: { api_key: "sk_live_abcdef" } }));
    expect(r.output).toEqual({ echo: "key=[REDACTED]" });
    expect(JSON.stringify(r.logs)).not.toContain("sk_live_abcdef");
    expect(r.logs[0]!.fields).toEqual({ key: "[REDACTED]", nested: { token: "[REDACTED]" } });
  });

  it("fails with TIMEOUT when the deadline has passed or is reached", async () => {
    expect((await res.invoke(request("greet", { name: "A" }, { deadlineIn: -1 }))).error?.code).toBe("TIMEOUT");
    const r = await res.invoke(request("slow", {}, { deadlineIn: 150 }));
    expect(r.error).toMatchObject({ code: "TIMEOUT", retryable: true });
  });

  it("gives a background action its full 15 minutes", async () => {
    const long = Resource.create({ id: "test-resource", actions: { left: { description: "Time left", execute: (_i, ctx) => ({ ms: ctx.remainingMs() }) } } });
    const m = manifest({ actions: [{ id: "left", permissions: [], timeout_seconds: 900 }] });
    const r = await long.invoke(request("left", {}, { deadlineIn: 3_600_000 }), { manifest: m });
    expect((r.output as { ms: number }).ms).toBeGreaterThan(890_000);
    expect((r.output as { ms: number }).ms).toBeLessThanOrEqual(900_000);
  });

  it("uses the manifest's action timeout", async () => {
    const m = manifest({ actions: [{ id: "slow", permissions: [], timeout_seconds: 1 }] });
    const started = Date.now();
    expect((await res.invoke(request("slow", {}), { manifest: m })).error?.code).toBe("TIMEOUT");
    expect(Date.now() - started).toBeLessThan(1900);
  });

  it("rejects knowledge documents of a type the processor does not accept", async () => {
    const kp = Resource.create({ actions: { process: { description: "p", execute: () => ({ chunks: [] }) } } });
    const m = manifest({ type: "knowledge_processor", accepts: ["text/*"], actions: [{ id: "process", permissions: [] }] });
    expect((await kp.invoke(request("process", { document: { content: "x", mime_type: "text/markdown; charset=utf-8" } }), { manifest: m })).status).toBe("ok");
    expect((await kp.invoke(request("process", { document: { content: "x", mime_type: "application/pdf" } }), { manifest: m })).error?.code).toBe("INVALID_INPUT");
  });

  it("TapaworkerError validates codes", () => {
    expect(() => new TapaworkerError("NOPE" as never, "x")).toThrow(/Unknown/);
  });
});
