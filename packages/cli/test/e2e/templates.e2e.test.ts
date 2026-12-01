/**
 * End to end: create every template in both languages, then validate, test, build and package it, and verify
 * the artifact (checksums, content digest, layout). Python needs the repo's .venv with both Python packages
 * (or TAPAWORKER_PYTHON); packaging Python vendors Lambda wheels, which needs network access.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { validateManifest } from "@tapaworker/manifest";
import { readTarGz } from "../../src/lib/tar.js";
import { REPO, tmp, tw } from "../helpers.js";

const TEMPLATES = ["basic-tool", "http-api-tool", "web-research-tool", "api-integration", "oauth-integration", "ai-skill", "workflow", "data-connector", "database-connector", "knowledge-processor"];
const venvPython = join(REPO, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const python = process.env.TAPAWORKER_PYTHON ?? (existsSync(venvPython) ? venvPython : undefined);
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

function verifyArtifact(path: string, id: string): void {
  const entries = readTarGz(readFileSync(path), gunzipSync);
  const files = new Map(entries.map((e) => [e.path, e.data]));
  for (const required of ["manifest.json", "tapaworker.resource.yaml", "docs/ACTIONS.md", "test-results.json", "sbom.json", "provenance.json", "checksums.sha256"]) {
    expect(files.has(required), `${required} in ${path}`).toBe(true);
  }
  expect(files.has("signature.json")).toBe(false);
  expect([...files.keys()].some((p) => p.startsWith("code/"))).toBe(true);
  // checksums.sha256 covers every other member, sorted, in sha256sum format.
  const lines = files.get("checksums.sha256")!.toString().trim().split("\n");
  const listed = lines.map((l) => {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(l);
    expect(m, l).not.toBeNull();
    expect(sha(files.get(m![2]!)!)).toBe(m![1]);
    return m![2]!;
  });
  expect(listed).toEqual([...files.keys()].filter((p) => p !== "checksums.sha256").sort());
  // content_digest = sha256 of the sorted checksum lines without manifest.json.
  const manifest = JSON.parse(files.get("manifest.json")!.toString()) as Record<string, unknown> & { artifact: { content_digest: string } };
  const content = lines.filter((l) => !l.endsWith("  manifest.json")).join("\n") + "\n";
  expect(manifest.artifact.content_digest).toBe(`sha256:${sha(content)}`);
  const { artifact: _a, ...resolved } = manifest;
  expect(validateManifest(resolved).errors).toEqual([]);
  expect(manifest.id).toBe(id);
  expect(JSON.parse(files.get("test-results.json")!.toString())).toMatchObject({ format: "tapaworker.test-report/1", result: "READY_FOR_REVIEW" });
  expect(JSON.parse(files.get("sbom.json")!.toString())).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5" });
}

function lifecycle(language: "typescript" | "python", template: string, env: NodeJS.ProcessEnv = {}) {
  const root = tmp(`tw-e2e-${language}-`);
  const dir = join(root, template);
  const id = `e2e-${template}`;
  const created = tw(["create", "--language", language, "--template", template, "--name", `E2E ${template}`, "--id", id, "--author", "E2E", "--dir", dir, "--json"], { env });
  expect(created.code, created.stderr).toBe(0);
  expect(existsSync(join(dir, ".gitignore"))).toBe(true);
  expect(readFileSync(join(dir, "tapaworker.resource.yaml"), "utf8")).not.toContain("{{resource_id}}");

  const validated = tw(["validate", "--json"], { cwd: dir, env });
  expect(validated.code, validated.stdout).toBe(0);

  const tested = tw(["test", "--offline", "--json"], { cwd: dir, env });
  const report = tested.json<{ result: string; sections: Array<{ name: string; checks: Array<{ name: string; status: string; message: string }> }> }>();
  const failed = report.sections.flatMap((s) => s.checks.filter((c) => c.status === "failed").map((c) => `${s.name}: ${c.name}: ${c.message}`));
  expect(failed).toEqual([]);
  expect(report.result).toBe("READY_FOR_REVIEW");
  expect(tested.code).toBe(0);

  const built = tw(["build", "--json"], { cwd: dir, env });
  expect(built.code, built.stderr).toBe(0);

  const packaged = tw(["package", "--offline", "--json"], { cwd: dir, env: { SOURCE_DATE_EPOCH: "1764547200", ...env } });
  expect(packaged.code, packaged.stderr + packaged.stdout).toBe(0);
  const p = packaged.json<{ artifact: string; result: string }>();
  expect(p.artifact.endsWith(`dist/${id}-0.1.0.tapaworker.tgz`) || p.artifact.endsWith(`dist\\${id}-0.1.0.tapaworker.tgz`)).toBe(true);
  verifyArtifact(p.artifact, id);
  return { dir, artifact: p.artifact };
}

describe("TypeScript templates", () => {
  it("has all 10 templates and an index", () => {
    const dirs = readdirSync(join(REPO, "templates", "typescript")).filter((d) => !d.includes("."));
    expect(dirs.sort()).toEqual([...TEMPLATES].sort());
    const index = JSON.parse(readFileSync(join(REPO, "templates", "typescript", "templates.json"), "utf8")) as { templates: Array<{ name: string }> };
    expect(index.templates.map((t) => t.name).sort()).toEqual([...TEMPLATES].sort());
  });

  for (const template of TEMPLATES) {
    it(`${template}: create, validate, test, build, package`, () => {
      lifecycle("typescript", template);
    });
  }

  it("packaging is byte-for-byte reproducible with SOURCE_DATE_EPOCH", () => {
    const { dir, artifact } = lifecycle("typescript", "basic-tool");
    const first = readFileSync(artifact);
    const again = tw(["package", "--offline", "--json"], { cwd: dir, env: { SOURCE_DATE_EPOCH: "1764547200" } });
    expect(again.code).toBe(0);
    expect(readFileSync(artifact).equals(first)).toBe(true);
  });

  it("the test report fails when a unit test fails", () => {
    const dir = join(tmp(), "broken");
    tw(["create", "--template", "basic-tool", "--name", "Broken", "--dir", dir]);
    const test = join(dir, "tests", "analyze-text.test.ts");
    writeFileSync(test, readFileSync(test, "utf8").replace("words: 7,", "words: 8,"));
    const r = tw(["test", "--offline", "--json"], { cwd: dir });
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ result: "NOT_READY" });
    const human = tw(["test", "--offline"], { cwd: dir });
    expect(human.stdout).toContain("Result: NOT READY");
    expect(tw(["package", "--offline"], { cwd: dir }).code).toBe(1);
  });
});

describe.skipIf(!python)("Python templates", () => {
  const env = { TAPAWORKER_PYTHON: python! };
  const pyTemplates = existsSync(join(REPO, "templates", "python")) ? readdirSync(join(REPO, "templates", "python")).filter((d) => TEMPLATES.includes(d)) : [];

  it("S1 ships all 10 Python templates", () => {
    expect(pyTemplates.sort()).toEqual([...TEMPLATES].sort());
  });

  for (const template of TEMPLATES) {
    it(`${template}: create, validate, test, build, package`, () => {
      lifecycle("python", template, env);
    });
  }
});
