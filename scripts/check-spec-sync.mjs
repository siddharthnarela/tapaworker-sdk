// CI guard: every packaged copy of the spec must equal the canonical spec/ folder.
//   - packages/manifest/spec/            (copied at build time by its sync-spec script)
//   - packages/python-sdk/.../_spec and python-testing conformance fixtures (python sync_spec.py --check)
//   - packages/security/src/vocabulary.generated.ts (generated from spec/permissions.yaml)
// Usage: node scripts/check-spec-sync.mjs [--python <interpreter>]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SPEC = join(ROOT, "spec");
const problems = [];

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// 1. @tapaworker/manifest bundled copy (only present after a build).
const manifestCopy = join(ROOT, "packages/manifest/spec");
if (existsSync(manifestCopy)) {
  for (const file of walk(manifestCopy)) {
    const rel = relative(manifestCopy, file);
    const canonical = join(SPEC, rel);
    if (!existsSync(canonical)) problems.push(`packages/manifest/spec/${rel} has no counterpart in spec/`);
    else if (!readFileSync(canonical).equals(readFileSync(file))) problems.push(`packages/manifest/spec/${rel} differs from spec/${rel} (run npm run build -w @tapaworker/manifest)`);
  }
} else {
  console.log("note: packages/manifest/spec not built yet; skipped that copy");
}

// 2. Python packages.
const pyIdx = process.argv.indexOf("--python");
const python = pyIdx > 0 ? process.argv[pyIdx + 1] : process.platform === "win32" ? "python" : "python3";
const syncPy = join(ROOT, "packages/python-sdk/scripts/sync_spec.py");
if (existsSync(syncPy)) {
  const r = spawnSync(python, [syncPy, "--check"], { encoding: "utf8" });
  if (r.error) problems.push(`could not run ${python}: ${r.error.message}`);
  else if (r.status !== 0) problems.push(`python sync_spec.py --check failed:\n${r.stdout}${r.stderr}`);
}

// 3. Security vocabulary.
const { render } = await import("../packages/security/scripts/sync-spec.mjs");
const { parse } = await import("yaml");
const expected = render(parse(readFileSync(join(SPEC, "permissions.yaml"), "utf8")));
const actual = readFileSync(join(ROOT, "packages/security/src/vocabulary.generated.ts"), "utf8");
if (expected !== actual) problems.push("packages/security/src/vocabulary.generated.ts is stale (run npm run sync-spec -w @tapaworker/security)");

if (problems.length) {
  console.error(`Spec copies are out of sync:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("All spec copies match spec/.");
