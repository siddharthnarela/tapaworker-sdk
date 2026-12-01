// Generate TypeScript types from spec/manifest.schema.json into src/generated/manifest.ts.
import { compile } from "json-schema-to-typescript";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(join(here, "..", "spec", "manifest.schema.json"), "utf8"));
delete schema.title; // name the root type ResourceManifest
delete schema.$id;
// x- extension keys: type them as unknown (the description-only schema would otherwise become an object type).
const relax = (node) => {
  if (!node || typeof node !== "object") return;
  if (node.patternProperties && node.patternProperties["^x-"]) node.patternProperties["^x-"] = {};
  for (const v of Object.values(node)) relax(v);
};
relax(schema);
const banner = `/* eslint-disable */
/**
 * GENERATED from spec/manifest.schema.json by scripts/gen-types.mjs. Do not edit by hand:
 * run \`npm run sync-spec && npm run gen-types\` in packages/manifest.
 */`;
const ts = await compile(schema, "ResourceManifest", {
  bannerComment: banner,
  additionalProperties: false,
  strictIndexSignatures: false,
  unreachableDefinitions: true,
  maxItems: -1,
  style: { singleQuote: false },
});
writeFileSync(join(here, "..", "src", "generated", "manifest.ts"), ts);
console.log("gen-types: wrote src/generated/manifest.ts");
