// Set the version of every Python package (pyproject.toml, version modules, and the testing package's
// pin on the SDK) and the resource action's default CLI version. Usage: node scripts/release/bump-python.mjs <version>   (e.g. 0.2.0 or 0.2.0-rc.1)
// With no argument it uses the version of the npm packages, so after `npx changeset version` you can run it bare.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, PYTHON_PACKAGES, npmPackages, toPep440, SEMVER } from "./versions.mjs";

const arg = process.argv[2] ?? npmPackages()[0]?.version;
if (!arg || !SEMVER.test(arg)) {
  console.error("usage: node scripts/release/bump-python.mjs <semver version>");
  process.exit(2);
}
const pep = toPep440(arg);
const [major, minor] = pep.split(".").map(Number);
// Same 0.x minor (or same major for >= 1.0) as the SDK release, as in pip's compatible-release spirit.
// A prerelease lower bound must name the prerelease itself, or pip would not select it.
const lower = /[a-z]/.test(pep) ? pep : `${major}.${minor}`;
const range = major === 0 ? `>=${lower},<${major}.${minor + 1}` : `>=${lower},<${major + 1}`;

function edit(file, fn) {
  const path = join(ROOT, file);
  const before = readFileSync(path, "utf8");
  const after = fn(before);
  if (after === before) return;
  writeFileSync(path, after);
  console.log(`updated ${file}`);
}

for (const p of PYTHON_PACKAGES) {
  edit(`${p.dir}/pyproject.toml`, (t) =>
    t.replace(/^version\s*=\s*"[^"]+"/m, `version = "${pep}"`)
      .replace(/"tapaworker-resource-sdk\s*[<>=~!][^"]*"/, `"tapaworker-resource-sdk${range}"`));
  for (const f of p.versionFiles) edit(`${p.dir}/${f}`, (t) => t.replace(/__version__\s*=\s*"[^"]+"/, `__version__ = "${pep}"`));
}
// The resource action's default CLI version moves with every release (check-versions.mjs enforces it).
edit("actions/resource-action/action.yml", (t) => t.replace(/(cli-version:[\s\S]*?default:\s*")[^"]+(")/, `$1${arg}$2`));
console.log(`Python packages and the resource action set to ${pep}`);
