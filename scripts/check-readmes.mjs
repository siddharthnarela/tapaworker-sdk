// The READMEs people read on npm: every complete manifest in them is valid, and every link works outside this repository
// (npm shows them without it). `--links` also opens every link.   node scripts/check-readmes.mjs [--links]
import { readFileSync } from "node:fs";
import { formatIssue, validateManifestText } from "../packages/manifest/dist/index.js";

const PACKAGES = ["cli", "resource-sdk", "testing", "manifest", "security"];
const problems = [];
const links = new Set();
let manifests = 0;
for (const p of PACKAGES) {
  const file = `packages/${p}/README.md`;
  const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  for (const [, yaml] of text.matchAll(/^```yaml\n(schema_version:[\s\S]*?)^```/gm)) {
    manifests++;
    for (const issue of validateManifestText(yaml).errors) problems.push(`${file}: ${formatIssue(issue)}`);
  }
  for (const [, url] of text.replace(/^```[\s\S]*?^```/gm, "").matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https:\/\//.test(url)) links.add(url);
    else if (!url.startsWith("#")) problems.push(`${file}: the link ${url} doesn't work on npm. Write the whole https:// address`);
  }
}
if (manifests < 2) problems.push("expected at least two complete manifests in the READMEs");
if (process.argv.includes("--links")) {
  await Promise.all([...links].map(async (url) => {
    // npm answers scripts with 403, so its pages are checked at the registry
    const at = url.replace("https://www.npmjs.com/package/", "https://registry.npmjs.org/");
    try {
      const res = await fetch(at, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return problems.push(`${url}: ${res.status}`);
      const anchor = new URL(url).hash.slice(1);
      if (anchor && url.includes("forge.tapaworker.in") && !(await res.text()).includes(`id="${anchor}"`)) problems.push(`${url}: no such heading`);
    } catch (e) {
      problems.push(`${url}: ${e.message}`);
    }
  }));
}
for (const p of problems) console.error(p);
console.log(`${PACKAGES.length} READMEs, ${manifests} manifests, ${links.size} links: ${problems.length ? `${problems.length} problems` : "fine"}`);
process.exit(problems.length ? 1 : 0);
