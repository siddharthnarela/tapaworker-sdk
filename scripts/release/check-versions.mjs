// Fail unless every published package carries the version in the tag. Used by release.yml before publishing.
// Usage: node scripts/release/check-versions.mjs v0.2.0     (or GITHUB_REF_NAME=v0.2.0)
import { readFileSync } from "node:fs";
import { RELEASE_REFS, RELEASE_REF_FILES, ROOT, npmPackages, pythonPackages, starterDependencyFiles, toPep440, SEMVER } from "./versions.mjs";
import { join } from "node:path";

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
// Starter projects must install this release. The CLI counts too: 0.4.0's TypeScript starters asked for
// @tapaworker/cli ^0.1.0, which was never published, so `npm install` failed in every new project.
const [maj, min] = pep.split(".").map(Number);
for (const f of starterDependencyFiles()) {
  const text = readFileSync(join(ROOT, f), "utf8");
  for (const m of text.matchAll(/"@tapaworker\/(?:resource-sdk|testing|cli)"\s*:\s*"([^"]+)"/g)) {
    if (m[1] !== `^${version}`) problems.push(`${f} asks for ${m[0]}, expected ^${version}`);
  }
  for (const m of text.matchAll(/tapaworker-(?:resource-sdk|testing)([<>=~!][^"\n]*)/g)) {
    const lo = /\>=\s*([0-9][^,\s]*)/.exec(m[1])?.[1];
    const hi = /<\s*([0-9][^,\s]*)/.exec(m[1])?.[1];
    const ok = lo && hi && lo.startsWith(`${maj}.${min}`) && hi === (maj === 0 ? `${maj}.${min + 1}` : `${maj + 1}`);
    if (!ok) problems.push(`${f} asks for ${m[0]}, which does not install ${pep}`);
  }
}
for (const f of RELEASE_REF_FILES) {
  const text = readFileSync(join(ROOT, f), "utf8");
  for (const re of RELEASE_REFS) for (const m of text.matchAll(re)) if (m[2] !== version) problems.push(`${f} names ${m[0]}, expected ${version}`);
}
if (problems.length) {
  console.error(`Version mismatch for ${tag}:\n  ${problems.join("\n  ")}\nRun \`npx changeset version\` and \`node scripts/release/bump-python.mjs\`, commit, then tag again.`);
  process.exit(1);
}
console.log(`All packages are at ${version} (Python ${pep}).`);
