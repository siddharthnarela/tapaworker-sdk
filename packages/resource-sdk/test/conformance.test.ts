/** Runs every spec/conformance invoke fixture against the TypeScript conformance resource through the runner. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as esbuild from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { loadProject, specDir, type ResolvedManifest } from "@tapaworker/manifest";
import { checkExpectations, loadInvokeFixtures, substituteTokens } from "@tapaworker/testing";
import { callRunner, type RunnerTarget } from "@tapaworker/testing";

const repoSpec = join(__dirname, "..", "..", "..", "spec");
const project = join(repoSpec, "conformance", "resources", "typescript");
let target: RunnerTarget;
let manifest: ResolvedManifest;

beforeAll(async () => {
  const out = join(mkdtempSync(join(tmpdir(), "tw-conf-")), "index.mjs");
  await esbuild.build({ entryPoints: [join(project, "src", "index.ts")], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "silent", nodePaths: [join(__dirname, "..", "..", "..", "node_modules")] });
  const p = loadProject(project);
  expect(p.validation.errors).toEqual([]);
  manifest = p.resolved!;
  target = { projectDir: project, language: "typescript", bundle: out };
});

describe("conformance resource", () => {
  it("uses the bundled spec fixtures", () => {
    expect(specDir()).toBeTruthy();
  });
  for (const kind of ["generic", "conformance"] as const) {
    for (const f of loadInvokeFixtures(kind)) {
      it(`${kind}/${f.name}`, async () => {
        const now = Date.now();
        const run = f.raw_stdin !== undefined ? await callRunner(target, f.raw_stdin, { raw: true }) : await callRunner(target, substituteTokens(f.request, manifest, now));
        expect(checkExpectations(run, substituteTokens(f.expect, manifest, now) as Record<string, unknown>)).toEqual([]);
      });
    }
  }
  it("has 8 generic and 25 conformance fixtures", () => {
    expect(loadInvokeFixtures("generic").length).toBe(8);
    expect(loadInvokeFixtures("conformance").length).toBe(25);
  });
});
