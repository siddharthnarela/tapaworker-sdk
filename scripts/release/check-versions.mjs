// Fail unless every published package carries the version in the tag. Used by release.yml before publishing.
// Usage: node scripts/release/check-versions.mjs v0.2.0     (or GITHUB_REF_NAME=v0.2.0)
import { readFileSync } from "node:fs";
import { npmPackages, pythonPackages, toPep440, SEMVER } from "./versions.mjs";

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "";
const version = tag.replace(/^v/, "");
if (!SEMVER.test(version)) {
  console.error(`tag "${tag}" is not v<semver>`);
  process.exit(2);
}
const pep = toPep440(version);
const problems = [];
for (const p of npmPackages()) if (p.version !== version) problems.push(`${p.name} (${p.dir}) is ${p.version}, expected ${version}`);
for (const p of pythonPackages()) if (p.version !== pep) problems.push(`${p.name} (${p.dir}) is ${p.version}, expected ${pep}`);
// The resource action installs the CLI at this version by default; a release tag also publishes the action.
const action = readFileSync(new URL("../../actions/resource-action/action.yml", import.meta.url), "utf8");
const cliDefault = /cli-version:[\s\S]*?default:\s*"([^"]+)"/.exec(action)?.[1];
if (cliDefault !== version) problems.push(`actions/resource-action/action.yml cli-version default is ${cliDefault}, expected ${version}`);
if (problems.length) {
  console.error(`Version mismatch for ${tag}:\n  ${problems.join("\n  ")}\nRun \`npx changeset version\` and \`node scripts/release/bump-python.mjs\`, commit, then tag again.`);
  process.exit(1);
}
console.log(`All packages are at ${version} (Python ${pep}).`);
