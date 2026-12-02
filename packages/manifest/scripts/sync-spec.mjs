// Copy the canonical spec files (repo-root spec/, owned by the spec maintainers) into this package,
// so the published package carries the exact schema and vocabulary it validates against.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "..", "..", "spec");
const target = join(here, "..", "spec");
const FILES = [
  "VERSION",
  "manifest.schema.json",
  "permissions.yaml",
  "error-codes.yaml",
  "invoke-request.schema.json",
  "invoke-response.schema.json",
  "describe.schema.json",
  "platform-gateway.schema.json",
];

if (!existsSync(source)) {
  if (existsSync(target)) {
    console.log("sync-spec: repo spec/ not found; keeping the bundled copy");
    process.exit(0);
  }
  console.error("sync-spec: cannot find spec/ at " + source);
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const f of FILES) {
  if (existsSync(join(source, f))) cpSync(join(source, f), join(target, f));
  else console.warn(`sync-spec: spec/${f} is missing`);
}
if (existsSync(join(source, "conformance"))) {
  // Fixtures only: the per-language conformance resources stay in the repo.
  cpSync(join(source, "conformance"), join(target, "conformance"), { recursive: true, filter: (p) => !p.includes(`conformance${sep}resources`) && !p.includes("__pycache__") });
}
console.log(`sync-spec: copied ${readdirSync(target).length} entries from spec/`);
