// Regenerates src/vocabulary.generated.ts from spec/permissions.yaml (the canonical vocabulary).
// Run: npm run sync-spec -w @tapaworker/security. The unit tests fail if the two drift apart.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const specPath = join(here, "..", "..", "..", "spec", "permissions.yaml");
const outPath = join(here, "..", "src", "vocabulary.generated.ts");

export function render(doc) {
  const entries = Object.entries(doc.permissions).map(([name, p]) =>
    `  ${JSON.stringify(name)}: { risk: ${JSON.stringify(p.risk)}, effect: ${JSON.stringify(p.effect)}, implies: ${JSON.stringify(p.implies ?? [])} },`,
  );
  return [
    "// GENERATED from spec/permissions.yaml by scripts/sync-spec.mjs. Do not edit by hand.",
    "export interface PermissionInfo { risk: \"low\" | \"medium\" | \"high\"; effect: \"read\" | \"write\" | \"external\"; implies: string[] }",
    `export const SPEC_PERMISSIONS_VERSION = ${JSON.stringify(String(doc.version))};`,
    "export const PERMISSIONS: Record<string, PermissionInfo> = {",
    ...entries,
    "};",
    "",
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const doc = parse(readFileSync(specPath, "utf8"));
  writeFileSync(outPath, render(doc));
  console.log(`wrote ${outPath} (${Object.keys(doc.permissions).length} permissions)`);
}
