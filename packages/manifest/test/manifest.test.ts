import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findProjectRoot,
  formatIssue,
  generateDocs,
  loadProject,
  permissionVocabulary,
  resolveManifest,
  specDir,
  validateManifest,
  validateManifestText,
} from "../src/index.js";

const fixtures = join(specDir(), "conformance", "manifests");

describe("conformance fixtures (manifest mode)", () => {
  for (const f of readdirSync(join(fixtures, "valid"))) {
    it(`valid/${f} has no errors`, () => {
      const r = validateManifestText(readFileSync(join(fixtures, "valid", f), "utf8"), { file: f });
      expect(r.errors).toEqual([]);
      expect(r.valid).toBe(true);
    });
  }
  for (const f of readdirSync(join(fixtures, "invalid"))) {
    it(`invalid/${f} reports its expected code`, () => {
      const text = readFileSync(join(fixtures, "invalid", f), "utf8");
      const expected = /^#\s*expected_error:\s*([a-z_]+)/m.exec(text)?.[1];
      const r = validateManifestText(text, { file: f });
      expect(r.valid).toBe(false);
      expect(r.errors.map((e) => e.code)).toContain(expected);
    });
  }
});

const base = `schema_version: "1.0"
id: word-counter
name: Word counter
description: Counts the words in a piece of text.
version: 1.0.0
type: tool
author: {name: Example}
license: MIT
runtime: {language: typescript, version: "22", entry: src/index.ts}
permissions: []
actions:
  - id: count
    name: Count
    description: Counts the words in the text.
    input_schema: {type: object, properties: {text: {type: string}}, required: [text]}
    output_schema: {type: object}
    permissions: []
    side_effects: none
    idempotent: true
    risk: low
    requires_approval: false
`;

describe("background actions (spec 1.2)", () => {
  const long = (extra: string, sv = "1.2") =>
    base.replace('schema_version: "1.0"', `schema_version: "${sv}"`) + `    timeout_seconds: 120\n${extra}execution: {timeout_seconds: 300}\n`;

  it("accepts a background action that runs for minutes", () => {
    const r = validateManifestText(long("    background: true\n"));
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.code)).not.toContain("long_action_not_background");
  });

  it("needs schema_version 1.2", () => {
    const r = validateManifestText(long("    background: true\n", "1.1"));
    expect(r.errors.map((e) => e.code)).toContain("schema_version_too_low");
  });

  it("warns about a long action that is not background", () => {
    const r = validateManifestText(long(""));
    expect(r.valid).toBe(true);
    expect(r.warnings.map((w) => w.code)).toContain("long_action_not_background");
  });
});

describe("error messages", () => {
  it("points at the unknown key with a did-you-mean hint", () => {
    const r = validateManifestText(base.replace("permissions: []\nactions:", "permisions: []\npermissions: []\nactions:"));
    const e = r.errors[0]!;
    expect(e.code).toBe("schema_violation");
    expect(e.message).toBe('Unknown key "permisions"');
    expect(e.hint).toContain('Did you mean "permissions"?');
    expect(e.line).toBe(10);
    expect(e.column).toBe(1);
    expect(formatIssue(e).startsWith("tapaworker.resource.yaml:10:1  error")).toBe(true);
  });

  it("explains enum mistakes", () => {
    const r = validateManifestText(base.replace("type: tool", "type: tol"));
    expect(r.errors[0]!.message).toContain("type must be one of");
    expect(r.errors[0]!.hint).toBe('Did you mean "tool"?');
  });

  it("flags a numeric schema_version with a quoting hint", () => {
    const r = validateManifestText(base.replace('schema_version: "1.0"', "schema_version: 1.0"));
    expect(r.errors[0]!.code).toBe("unsupported_schema_version");
    expect(r.errors[0]!.hint).toContain('"1.0"');
  });

  it("reports YAML syntax errors with a position", () => {
    const r = validateManifestText("id: [unclosed\n");
    expect(r.errors[0]!.code).toBe("yaml_syntax");
    expect(r.errors[0]!.line).toBeGreaterThan(0);
  });

  it("suggests the permission union", () => {
    const r = validateManifestText(base.replace("    permissions: []\n    side_effects: none", "    permissions: [knowledge.read]\n    side_effects: read"));
    expect(r.errors.map((e) => e.code)).toEqual(["permissions_mismatch"]);
    expect(r.errors[0]!.hint).toBe("Set permissions: [knowledge.read]");
  });

  it("accepts oauth2 for offered providers and warns for others", () => {
    const withAuth = (provider: string) => base.replace("permissions: []\nactions:",
      `permissions: []\nauth: {type: oauth2, oauth2: {provider: ${provider}, scopes: [email]}}\nactions:`);
    const google = validateManifestText(withAuth("google"));
    expect(google.valid).toBe(true);
    expect(google.warnings.map((w) => w.code)).not.toContain("oauth_not_supported_yet");
    const zoho = validateManifestText(withAuth("zoho"));
    expect(zoho.valid).toBe(true);
    expect(zoho.warnings.map((w) => w.code)).toContain("oauth_not_supported_yet");
    expect(validateManifestText(base).warnings.map((w) => w.code)).not.toContain("oauth_not_supported_yet");
  });

  it("warns about wildcard hosts and missing examples", () => {
    const text = base
      .replace("permissions: []\nactions:", 'permissions: [internet.read]\nnetwork: {allow: ["*.example.com"]}\nactions:')
      .replace("    permissions: []\n    side_effects: none\n    idempotent: true\n    risk: low", "    permissions: [internet.read]\n    side_effects: read\n    idempotent: true\n    risk: medium");
    const r = validateManifestText(text);
    expect(r.valid).toBe(true);
    expect(r.warnings.map((w) => w.code).sort()).toEqual(["examples_missing", "wildcard_host"]);
  });
});

describe("project mode", () => {
  const project = () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-manifest-"));
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "schemas"));
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "src", "index.ts"), "export default {}");
    writeFileSync(join(dir, "README.md"), "# x");
    writeFileSync(join(dir, "schemas", "count.input.json"), JSON.stringify({ type: "object", properties: { text: { type: "string" } } }));
    writeFileSync(join(dir, "tapaworker.resource.yaml"), base.replace("input_schema: {type: object, properties: {text: {type: string}}, required: [text]}", "input_schema: schemas/count.input.json"));
    return dir;
  };

  it("resolves path schemas and applies defaults", () => {
    const dir = project();
    const p = loadProject(dir);
    expect(p.validation.errors).toEqual([]);
    expect(p.resolved!.actions![0]!.input_schema).toEqual({ type: "object", properties: { text: { type: "string" } } });
    expect(p.resolved!.execution).toEqual({ timeout_seconds: 30, memory_mb: 256, retries: { max: 0, backoff: "exponential" } });
    expect(p.resolved!.network).toEqual({ allow: [] });
    expect(p.resolved!.runtime!.export).toBe("default");
    expect(p.language).toBe("typescript");
  });

  it("reports missing files with file_not_found", () => {
    const dir = project();
    writeFileSync(join(dir, "tapaworker.resource.yaml"), base.replace("src/index.ts", "src/missing.ts").replace("output_schema: {type: object}", "output_schema: schemas/nope.json"));
    const r = loadProject(dir).validation;
    expect(r.errors.filter((e) => e.code === "file_not_found").map((e) => e.path).sort()).toEqual(["/actions/0/output_schema", "/runtime/entry"]);
  });

  it("a packaged Worker's bundled skill files must be in docs/, and content needs no tests directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-worker-"));
    writeFileSync(join(dir, "tapaworker.resource.yaml"), readFileSync(join(fixtures, "valid", "worker-clinic-helper.yaml")));
    let r = loadProject(dir).validation;
    expect(r.errors.map((e) => [e.code, e.path])).toEqual([["file_not_found", "/worker/skills/0/instructions"]]);
    expect(r.warnings.map((e) => e.code)).not.toContain("tests_missing");
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "TREATMENT_FOLLOW_UP.md"), "# Treatment follow-up\n");
    r = loadProject(dir).validation;
    expect(r.errors).toEqual([]);
  });

  it("checks schema files: not JSON, not an object schema", () => {
    const dir = project();
    writeFileSync(join(dir, "schemas", "count.input.json"), '{"type": "string"}');
    const r = loadProject(dir).validation;
    expect(r.errors.map((e) => e.code)).toContain("input_schema_not_object");
    writeFileSync(join(dir, "schemas", "count.input.json"), "{oops");
    expect(loadProject(dir).validation.errors[0]!.code).toBe("invalid_json_schema");
  });

  it("finds the project root from a subdirectory", () => {
    const dir = project();
    expect(findProjectRoot(join(dir, "src"))).toBe(dir);
    expect(findProjectRoot(tmpdir())).toBeUndefined();
  });
});

describe("docs and vocabulary", () => {
  it("generates Markdown for actions", () => {
    const r = validateManifest(validateManifestText(base).manifest);
    const md = generateDocs(resolveManifest(r.manifest!));
    expect(md).toContain("# Word counter");
    expect(md).toContain("### `count`");
    expect(md).toContain("| `text` | string | yes |");
  });

  it("loads the permission vocabulary from spec/permissions.yaml", () => {
    const v = permissionVocabulary();
    expect(v["internet.write"]!.implies).toEqual(["internet.read"]);
    expect(v["database.read"]).toBeDefined();
  });
});
