// Cross-language conformance: the canonical fixtures in spec/conformance against BOTH SDKs, driven by one harness.
//
//   1. manifest fixtures   -> the TypeScript validator (@tapaworker/manifest) and the Python validator (tapaworker.manifest)
//   2. invoke fixtures     -> the TypeScript runner (conformance resource in packages/resource-sdk/conformance)
//                             and the Python runner (spec/conformance/resources/python), through @tapaworker/testing
//   3. platform fixtures   -> the TypeScript gateway client (createGatewayServices) and the Python one
//                             (gateway_services), each against a fake proxy on a real socket (spec 1.1)
//   4. workflow templates  -> both SDKs' template renderers (spec/conformance/workflow/templates.json)
//
// Each SDK's own test suite runs its fixtures too. This job proves the two implementations agree, fixture by fixture.
// Needs `npm run build` and a Python with tapaworker-resource-sdk installed (TAPAWORKER_PYTHON or python3).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parse, stringify } from "yaml";
import { loadProject } from "@tapaworker/manifest";
import { findPython, runInvokeConformance, runManifestConformance, runPlatformConformance, runWorkflowTemplateConformance } from "@tapaworker/testing";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SPEC = join(ROOT, "spec", "conformance");
const python = process.env.TAPAWORKER_PYTHON ?? findPython(ROOT);
const failures = [];
const tally = { passed: 0, failed: 0, skipped: 0 };

function report(suite, results) {
  for (const r of results) {
    tally[r.status]++;
    if (r.status === "failed") failures.push(`${suite} :: ${r.name}: ${r.message}`);
  }
  const c = (s) => results.filter((r) => r.status === s).length;
  console.log(`${suite.padEnd(44)} ${c("passed")} passed, ${c("failed")} failed, ${c("skipped")} skipped`);
}

// 1a. Manifest fixtures, TypeScript validator.
report("manifests / TypeScript validator", runManifestConformance());

// 1b. Manifest fixtures, Python validator (same pass/fail rule as runManifestConformance).
const pyValidate = `
import json, sys
from pathlib import Path
from tapaworker.manifest import load_manifest_file, validate_manifest
out = {}
for p in sys.argv[1:]:
    try:
        r = validate_manifest(load_manifest_file(Path(p)))
        out[p] = {"valid": r.ok, "codes": sorted(set(r.codes))}
    except Exception as e:  # a loader error counts as invalid with its class name
        out[p] = {"valid": False, "codes": [type(e).__name__]}
print(json.dumps(out))
`;
const manifestFiles = ["valid", "invalid"].flatMap((k) =>
  readdirSync(join(SPEC, "manifests", k)).filter((f) => f.endsWith(".yaml")).sort().map((f) => join(SPEC, "manifests", k, f)));
const py = spawnSync(python, ["-c", pyValidate, ...manifestFiles], { encoding: "utf8" });
if (py.status !== 0) {
  failures.push(`manifests / Python validator: could not run ${python}: ${py.error?.message ?? py.stderr.trim().split("\n").pop()}`);
} else {
  const byFile = JSON.parse(py.stdout);
  const results = manifestFiles.map((file) => {
    const kind = file.includes("/invalid/") ? "invalid" : "valid";
    const name = `${kind}/${file.split("/").pop()}`;
    const r = byFile[file];
    if (kind === "valid") return { name, status: r.valid ? "passed" : "failed", message: r.valid ? "" : `unexpected errors: ${r.codes.join(", ")}` };
    const expected = /^#\s*expected_error:\s*([a-z_]+)/m.exec(readFileSync(file, "utf8"))?.[1];
    const ok = !r.valid && (!expected || r.codes.includes(expected));
    return { name, status: ok ? "passed" : "failed", message: ok ? "" : `expected ${expected}, got ${r.codes.join(", ") || "valid"}` };
  });
  report("manifests / Python validator", results);
}

// 2. Invoke fixtures through each runner.
const work = mkdtempSync(join(tmpdir(), "tapaworker-conformance-"));
try {
  // TypeScript conformance resource (spec/conformance/resources/typescript), bundled like `tapaworker build` does.
  // If it has no manifest of its own, the neutral one plus a typescript runtime block is used.
  const tsSource = join(SPEC, "resources/typescript");
  let tsProject = tsSource;
  if (!existsSync(join(tsSource, "tapaworker.resource.yaml"))) {
    tsProject = join(work, "typescript");
    cpSync(tsSource, tsProject, { recursive: true });
    const neutral = parse(readFileSync(join(SPEC, "resources/conformance-resource.yaml"), "utf8"));
    writeFileSync(join(tsProject, "tapaworker.resource.yaml"), stringify({ ...neutral, runtime: { language: "typescript", version: "22", entry: "src/index.ts" } }));
  }
  const entry = parse(readFileSync(join(tsProject, "tapaworker.resource.yaml"), "utf8")).runtime.entry;
  const bundle = join(work, "conformance.mjs");
  await build({
    entryPoints: [join(tsProject, entry)], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20",
    nodePaths: [join(ROOT, "node_modules")], logLevel: "silent",
    banner: { js: "import { createRequire as __c } from 'node:module'; const require = __c(import.meta.url);" },
  });

  const targets = [
    { label: "TypeScript", target: { projectDir: tsProject, language: "typescript", bundle } },
    { label: "Python", target: { projectDir: join(SPEC, "resources/python"), language: "python", python } },
  ];
  for (const { label, target } of targets) {
    const project = loadProject(target.projectDir);
    if (!project.resolved) {
      failures.push(`invoke / ${label}: conformance manifest is invalid: ${project.validation.errors.map((e) => e.message).join("; ")}`);
      continue;
    }
    report(`invoke / ${label} runner`, await runInvokeConformance(target, project.resolved, { kinds: ["generic", "conformance"] }));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// 3 + 4. Platform gateway fixtures and workflow templates, both SDKs.
report("platform / TypeScript gateway client", await runPlatformConformance());
report("workflow templates / TypeScript", runWorkflowTemplateConformance());
for (const [suite, args] of [
  ["platform / Python gateway client", ["platform-conformance", "--fixtures", join(SPEC, "platform"), "--json"]],
  ["workflow templates / Python", ["templates", "--file", join(SPEC, "workflow", "templates.json"), "--json"]],
]) {
  const r = spawnSync(python, ["-m", "tapaworker_testing", ...args], { encoding: "utf8", cwd: ROOT });
  try {
    report(suite, JSON.parse(r.stdout));
  } catch {
    failures.push(`${suite}: could not run ${python} -m tapaworker_testing ${args[0]}: ${r.error?.message ?? (r.stderr || r.stdout).trim().split("\n").pop()}`);
  }
}

console.log(`\n${tally.passed} passed, ${tally.failed} failed, ${tally.skipped} skipped`);
if (failures.length) {
  console.error(`\nConformance failures:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
