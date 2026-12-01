import { describe, expect, it } from "vitest";
import { Resource, evaluateCondition, renderTemplates, z } from "../src/index.js";
import { manifest, request } from "./helpers.js";

const scope = { input: { name: "Asha", n: 3, tags: ["a"] }, config: { cc: "+91" }, steps: { s1: { status: "ok" as const, output: { found: true, phone: "+91 1" } } } };

describe("templates", () => {
  it("keeps JSON types for whole templates and interpolates text", () => {
    expect(renderTemplates({ a: "{{ input.n }}", b: "Hi {{ input.name }} ({{ config.cc }})", c: "{{ steps.s1.output.found }}", d: "{{ input.missing.x }}", e: ["{{ input.tags.0 }}"] }, scope)).toEqual({
      a: 3,
      b: "Hi Asha (+91)",
      c: true,
      d: null,
      e: ["a"],
    });
  });
});

describe("text interpolation matches the Python SDK (json.dumps)", () => {
  it("uses Python separators and ASCII escapes", () => {
    expect(renderTemplates("x={{ input.obj }}", { input: { obj: { a: [1, true, null], é: "ü" } }, config: {}, steps: {} })).toBe('x={"a": [1, true, null], "\\u00e9": "\\u00fc"}');
  });
});

describe("when grammar", () => {
  it("compares references and literals, never evaluating code", () => {
    expect(evaluateCondition('steps.s1.status == "ok"', scope)).toBe(true);
    expect(evaluateCondition("input.n >= 3", scope)).toBe(true);
    expect(evaluateCondition("!steps.s1.output.found", scope)).toBe(false);
    expect(evaluateCondition("input.missing", scope)).toBe(false);
    expect(evaluateCondition('input.name != "Asha"', scope)).toBe(false);
    expect(() => evaluateCondition("process.exit(1)", scope)).toThrow();
  });
});

describe("workflow run", () => {
  const res = Resource.create({
    actions: {
      upper: { description: "u", input: z.object({ s: z.string() }), output: z.object({ s: z.string() }), execute: (i) => ({ s: i.s.toUpperCase() }) },
      greet: { description: "g", execute: (i) => ({ greeting: `Hello ${(i as { name: string | null }).name ?? "there"}` }) },
    },
  });
  const m = manifest({
    type: "workflow",
    actions: [
      { id: "run", permissions: [], input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
      { id: "upper", permissions: [] },
      { id: "greet", permissions: [] },
    ],
    steps: [
      { id: "u", uses: "action:upper", with: { s: "{{ input.name }}" } },
      { id: "crm", uses: "crm-lookup@^1.0.0#find", with: { name: "{{ steps.u.output.s }}" }, on_error: "continue" },
      { id: "g", uses: "action:greet", when: 'steps.crm.status == "ok"', with: { name: "{{ steps.crm.output.first }}" } },
    ],
  });

  it("runs steps in order with remote calls", async () => {
    const resources = { invoke: async () => ({ first: "ASHA!" }) };
    const r = await res.invoke(request("run", { name: "asha" }), { manifest: m, resources });
    expect(r.output).toEqual({ greeting: "Hello ASHA!" });
  });

  it("continues after a failed step and returns the last ok output", async () => {
    const r = await res.invoke(request("run", { name: "asha" }), { manifest: m });
    expect(r.output).toEqual({ s: "ASHA" });
  });

  it("validates the run input from the manifest schema", async () => {
    expect((await res.invoke(request("run", {}), { manifest: m })).error?.code).toBe("INVALID_INPUT");
  });
});
