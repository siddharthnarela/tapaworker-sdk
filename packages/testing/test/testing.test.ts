import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Resource, z } from "@tapaworker/resource-sdk";
import {
  ReportBuilder,
  buildRequest,
  createFakeFetch,
  formatReport,
  invoke,
  invokeError,
  invokeOk,
  loadLocalSettings,
  mockContext,
  parseDotenv,
  runManifestConformance,
  substituteTokens,
} from "../src/index.js";

const resource = Resource.create({
  actions: {
    weather: {
      description: "w",
      input: z.object({ city: z.string() }),
      permissions: ["internet.read"],
      async execute(input, ctx) {
        const res = await ctx.fetch(`https://api.example.com/w?city=${input.city}`);
        return (await res.json()) as Record<string, unknown>;
      },
    },
    search: { description: "s", permissions: ["knowledge.read"], execute: async (_i, ctx) => ({ hits: await ctx.knowledge.search("refund") }) },
  },
});
const manifest = {
  id: "weather",
  version: "1.0.0",
  permissions: ["internet.read", "knowledge.read"],
  network: { allow: ["api.example.com"] },
  actions: [
    { id: "weather", permissions: ["internet.read"] },
    { id: "search", permissions: ["knowledge.read"] },
  ],
};

describe("invoke helpers", () => {
  it("runs in process with a fake fetch and records calls", async () => {
    const fetch = createFakeFetch().get("https://api.example.com/w*", { json: { temp: 31 } });
    expect(await invokeOk(resource, "weather", { city: "Pune" }, { manifest, fetch })).toEqual({ temp: 31 });
    expect(fetch.calls[0]!.url).toBe("https://api.example.com/w?city=Pune");
  });

  it("network policy still applies before the fake", async () => {
    const fetch = createFakeFetch().get("https://api.example.com/w*", { json: {} });
    const err = await invokeError(resource, "weather", { city: "Pune" }, { manifest: { ...manifest, network: { allow: [] } }, fetch });
    expect(err.code).toBe("PERMISSION_DENIED");
    expect(fetch.calls).toEqual([]);
  });

  it("fake fetch fails loudly on unmatched routes and enforces its own allow list", async () => {
    await expect(createFakeFetch()("https://x.example.com/")).rejects.toThrow(/no route/);
    await expect(createFakeFetch([], { allow: ["a.example.com"] })("https://b.example.com/")).rejects.toThrow(/allow list/);
    expect((await createFakeFetch([], { onUnmatched: "404" })("https://x.example.com/")).status).toBe(404);
  });

  it("provides knowledge documents", async () => {
    const out = await invokeOk<{ hits: Array<{ id: string }> }>(resource, "search", {}, { manifest, knowledge: [{ id: "k1", text: "Refund policy: 7 days" }, { id: "k2", text: "Shipping" }] });
    expect(out.hits.map((h) => h.id)).toEqual(["k1"]);
  });

  it("builds requests and mock contexts with local defaults", () => {
    const r = buildRequest("a", {}, { permissions: ["x.read"], deadlineInMs: 1000 });
    expect(r.context.env).toBe("local");
    expect(r.context.permissions).toEqual(["x.read"]);
    expect(mockContext({ locale: "hi-IN" }).locale).toBe("hi-IN");
  });

  it("invoke without a manifest uses the code's declarations", async () => {
    const res = await invoke(resource, "weather", { city: 1 }, { manifest: false });
    expect(res.error?.code).toBe("INVALID_INPUT");
  });
});

describe("local settings", () => {
  it("reads config.yaml, then .env for secrets, then the environment", () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-env-"));
    writeFileSync(join(dir, "config.yaml"), "region: in\n");
    writeFileSync(join(dir, ".env"), '# comment\nexport api_key="abc 123"\nOTHER=1 # trailing\n');
    const s = loadLocalSettings(
      dir,
      { required: [{ key: "region" }, { key: "api_key", secret: true }, { key: "zone" }], optional: [{ key: "units", default: "metric" }] },
      { zone: "z1" },
    );
    expect(s.config).toEqual({ region: "in", zone: "z1", units: "metric" });
    expect(s.secrets).toEqual({ api_key: "abc 123" });
    expect(s.sources).toMatchObject({ region: "config.yaml", api_key: ".env", zone: "environment", units: "default" });
    expect(s.missing).toEqual([]);
    expect(parseDotenv("A=1 # c\nB='x # y'")).toEqual({ A: "1", B: "x # y" });
  });
});

describe("report", () => {
  it("summarises sections and the result", () => {
    const b = new ReportBuilder().pass("Manifest Validation", "schema").warn("Security Checks", "dep", "old").fail("Execution Tests", "unit", "1 failing");
    const r = b.build({ resource: { id: "x", version: "1.0.0" }, sdk: { language: "typescript", name: "@tapaworker/resource-sdk", version: "0.1.0" }, generatedAt: "2026-12-01T00:00:00Z" });
    expect(r.format).toBe("tapaworker.test-report/1");
    expect(r.result).toBe("NOT_READY");
    expect(r.summary).toEqual({ passed: 1, failed: 1, warnings: 1, skipped: 0 });
    expect(r.sections.map((s) => s.name)).toEqual(["Manifest Validation", "Action Registration", "Input Validation", "Output Validation", "Permission Validation", "Security Checks", "Execution Tests"]);
    const text = formatReport(r);
    expect(text).toContain("Manifest Validation:   PASSED");
    expect(text).toContain("Execution Tests:       FAILED");
    expect(text).toContain("Result: NOT READY");
  });
});

describe("conformance helpers", () => {
  it("substitutes tokens", () => {
    const m = { id: "r-x", version: "2.0.0", permissions: ["internet.read"], configuration: { required: [{ key: "k", secret: false }, { key: "s", secret: true }], optional: [] }, actions: [{ id: "a", permissions: [] }, { id: "b", permissions: ["internet.read"] }] };
    expect(substituteTokens({ id: "$RESOURCE_ID", a: "$FIRST_ACTION", p: "$PERMISSIONED_ACTION", c: "$REQUIRED_CONFIG", s: "$REQUIRED_SECRETS", d: "$NOW+10", x: "keep" }, m as never, 100)).toEqual({
      id: "r-x", a: "a", p: "b", c: { k: "conformance-value" }, s: { s: "conformance-value" }, d: 110, x: "keep",
    });
  });

  it("passes every manifest fixture", () => {
    const results = runManifestConformance();
    expect(results.length).toBe(49);
    expect(results.filter((r) => r.status !== "passed")).toEqual([]);
  });
});
