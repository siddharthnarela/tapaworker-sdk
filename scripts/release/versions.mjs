// Version bookkeeping shared by the release scripts. All published packages move in lockstep:
// npm packages through changesets (fixed group), Python packages through bump-python.mjs.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Published npm workspaces (private ones are skipped). */
export function npmPackages() {
  const root = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  return root.workspaces
    .map((dir) => ({ dir, pkg: JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")) }))
    .filter(({ pkg }) => !pkg.private)
    .map(({ dir, pkg }) => ({ dir, name: pkg.name, version: pkg.version }));
}

/** Python packages and the files that carry their version. */
export const PYTHON_PACKAGES = [
  { dir: "packages/python-sdk", name: "tapaworker-resource-sdk", versionFiles: ["src/tapaworker/_version.py"] },
  { dir: "packages/python-testing", name: "tapaworker-testing", versionFiles: ["src/tapaworker_testing/__init__.py"] },
];

export function pythonVersion(dir) {
  const text = readFileSync(join(ROOT, dir, "pyproject.toml"), "utf8");
  const m = /^version\s*=\s*"([^"]+)"/m.exec(text);
  if (!m) throw new Error(`${dir}/pyproject.toml has no static version`);
  return m[1];
}

export function pythonPackages() {
  return PYTHON_PACKAGES.filter((p) => existsSync(join(ROOT, p.dir, "pyproject.toml"))).map((p) => ({ ...p, version: pythonVersion(p.dir) }));
}

/** Starter projects that depend on the SDK: `tapaworker create` templates, the repo templates and the examples.
 *  Their ranges move with every release (bump-python.mjs) so a new project installs the release it was made with. */
export function starterDependencyFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (["requirements.txt", "pyproject.toml", "package.json"].includes(e.name)) out.push(rel);
    }
  };
  for (const d of ["templates", "repo-templates", "examples"]) if (existsSync(join(ROOT, d))) walk(d);
  return out;
}

/** Files that tell people which release to use: the action's tag and CLI version in workflows, and the Python packages'
 *  git tag in the docs. bump-python.mjs moves them, check-versions.mjs checks them. */
export const RELEASE_REF_FILES = [
  "docs/quickstart.md",
  "actions/resource-action/README.md",
  "repo-templates/_overlay/typescript/.github/workflows/tapaworker.yml",
  "repo-templates/_overlay/python/.github/workflows/tapaworker.yml",
  "repo-templates/typescript/.github/workflows/tapaworker.yml",
  "repo-templates/python/.github/workflows/tapaworker.yml",
];
/** Each pattern captures (before)(version): resource-action@vX, cli-version: "X", tapaworker-sdk@vX#subdirectory. */
export const RELEASE_REFS = [
  /(resource-action@v)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g,
  /(cli-version: ")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g,
  /(tapaworker-sdk@v)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g,
];

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

/** npm "1.2.3-rc.1" -> PEP 440 "1.2.3rc1"; plain versions are unchanged. */
export function toPep440(v) {
  const m = SEMVER.exec(v);
  if (!m) throw new Error(`not a semver version: ${v}`);
  const base = `${m[1]}.${m[2]}.${m[3]}`;
  if (!m[4]) return base;
  const pre = /^(alpha|a|beta|b|rc)\.?(\d+)$/.exec(m[4]);
  if (!pre) throw new Error(`prerelease "${m[4]}" must look like alpha.N, beta.N or rc.N`);
  const tag = { alpha: "a", a: "a", beta: "b", b: "b", rc: "rc" }[pre[1]];
  return `${base}${tag}${pre[2]}`;
}
