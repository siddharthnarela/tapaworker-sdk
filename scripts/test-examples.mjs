// Runs every example the way a resource author would: typecheck (TypeScript), `tapaworker validate`, `tapaworker test`
// (which runs the conformance checks, the security checker and the example's own tests).
// Python examples need an interpreter with tapaworker-resource-sdk and tapaworker-testing installed:
// set TAPAWORKER_PYTHON, or activate a virtualenv. Usage: node scripts/test-examples.mjs [name...]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "packages/cli/dist/bin.js");
if (!existsSync(CLI)) {
  console.error("packages/cli is not built: run `npm run build` first");
  process.exit(2);
}
const only = process.argv.slice(2);
const examples = readdirSync(join(ROOT, "examples"), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, "examples", d.name, "tapaworker.resource.yaml")))
  .map((d) => d.name)
  .filter((n) => only.length === 0 || only.includes(n));

const failures = [];
for (const name of examples) {
  const dir = join(ROOT, "examples", name);
  if (existsSync(join(dir, "tsconfig.json"))) {
    console.log(`\n=== ${name}: tsc --noEmit`);
    const tsc = spawnSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", dir], { stdio: "inherit" });
    if (tsc.status !== 0) { failures.push(`${name}: typecheck failed`); continue; }
  }
  for (const command of ["validate", "test"]) {
    console.log(`\n=== ${name}: tapaworker ${command}`);
    const r = spawnSync(process.execPath, [CLI, "--no-color", "-C", dir, command], { stdio: "inherit" });
    if (r.status !== 0) {
      failures.push(`${name}: tapaworker ${command} exited ${r.status}`);
      break;
    }
  }
}
if (examples.length === 0) failures.push("no examples found");
if (failures.length) {
  console.error(`\nExamples failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`\nAll ${examples.length} examples passed validate and test.`);
