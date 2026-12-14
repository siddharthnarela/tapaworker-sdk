// Release smoke test: install the npm packages exactly as users will get them (from `npm pack` tarballs, outside
// this repository) and run the CLI end to end. Catches a missing file in "files", a broken bin, a dependency that
// only resolves inside the workspace, and templates that do not survive packaging.
//
//   node scripts/smoke-packed.mjs [--keep] [--out <dir>]
//
// --out <dir> also keeps the tarballs there (release.yml uploads them and attaches them to the GitHub release).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes("--keep");
const outIdx = args.indexOf("--out");
const out = outIdx >= 0 ? resolve(args[outIdx + 1]) : null;
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function run(cmd, argv, cwd, { quiet = false } = {}) {
  console.log(`$ ${[cmd, ...argv].join(" ")}${cwd === ROOT ? "" : `   (in ${cwd})`}`);
  return execFileSync(cmd, argv, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", quiet ? "pipe" : "inherit"], env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } });
}

const work = mkdtempSync(join(tmpdir(), "tapaworker-smoke-"));
const packs = join(work, "packs");
mkdirSync(packs);

try {
  // 1. Pack every public workspace.
  const workspaces = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).workspaces;
  const tarballs = {};
  for (const dir of workspaces) {
    const pkg = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
    if (pkg.private) continue;
    const info = JSON.parse(run(npm, ["pack", "--json", "--pack-destination", packs, "--workspace", dir], ROOT, { quiet: true }));
    const entry = info[0];
    const files = entry.files.map((f) => f.path);
    if (!files.includes("package.json") || !files.some((f) => f.startsWith("dist/"))) throw new Error(`${pkg.name}: tarball has no dist/`);
    const forbidden = files.filter((f) => /(^|\/)\.env$|\.pem$|(^|\/)node_modules\/|^src\/|^test\//.test(f));
    if (forbidden.length) throw new Error(`${pkg.name}: tarball contains files that should not ship: ${forbidden.join(", ")}`);
    tarballs[pkg.name] = join(packs, entry.filename);
    console.log(`  packed ${pkg.name}@${pkg.version}: ${entry.entryCount} files, ${(entry.size / 1024).toFixed(1)} KiB`);
  }

  // 2. Install the CLI (and, through it, every other package) into a clean project, from the tarballs only.
  const app = join(work, "app");
  mkdirSync(app);
  // Overrides make every @tapaworker/* dependency resolve to the local tarball, never to the registry.
  const overrides = Object.fromEntries(Object.entries(tarballs).map(([n, t]) => [n, `file:${t}`]));
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module", dependencies: overrides, overrides: { ...overrides } }, null, 2));
  run(npm, ["install", "--no-audit", "--no-fund"], app);
  const bin = join(app, "node_modules", ".bin", process.platform === "win32" ? "tapaworker.cmd" : "tapaworker");

  const version = run(bin, ["--version"], app).trim();
  const expected = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8")).version;
  if (!version.includes(expected)) throw new Error(`tapaworker --version printed "${version}", expected ${expected}`);

  // 3. The public API of each library imports from the installed copy.
  for (const name of Object.keys(tarballs)) {
    run(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(name)}); if (!Object.keys(m).length) throw new Error("empty exports");`], app);
  }

  // 4. Create a TypeScript resource with the installed CLI, point it at the tarballs, then validate, test and package it.
  run(bin, ["create", "demo", "--language", "typescript", "--template", "basic-tool", "--name", "Smoke Demo", "--id", "smoke-demo"], app);
  const demo = join(app, "demo");
  const demoPkgPath = join(demo, "package.json");
  const demoPkg = JSON.parse(readFileSync(demoPkgPath, "utf8"));
  // The tarballs replace these ranges below, so first check that they would install this release from npm.
  for (const field of ["dependencies", "devDependencies"]) {
    for (const [dep, range] of Object.entries(demoPkg[field] ?? {})) {
      if (tarballs[dep] && range !== `^${expected}`) throw new Error(`the starter project asks for ${dep} ${range}, expected ^${expected}: a new project could not be installed`);
    }
  }
  demoPkg.overrides = overrides;
  for (const field of ["dependencies", "devDependencies"]) {
    for (const dep of Object.keys(demoPkg[field] ?? {})) if (tarballs[dep]) demoPkg[field][dep] = `file:${tarballs[dep]}`;
  }
  writeFileSync(demoPkgPath, JSON.stringify(demoPkg, null, 2));
  run(npm, ["install", "--no-audit", "--no-fund"], demo);
  run(bin, ["validate"], demo);
  run(bin, ["test"], demo);
  run(bin, ["package"], demo);
  const artifacts = readdirSync(join(demo, "dist")).filter((f) => f.endsWith(".tapaworker.tgz"));
  if (artifacts.length !== 1) throw new Error(`expected one .tapaworker.tgz in demo/dist, found ${artifacts.length}`);

  if (out) {
    mkdirSync(out, { recursive: true });
    for (const t of Object.values(tarballs)) copyFileSync(t, join(out, t.split(/[\\/]/).pop()));
    console.log(`tarballs copied to ${out}`);
  }
  console.log(`\nSmoke test passed: ${Object.keys(tarballs).length} packages install from their tarballs and the CLI works end to end.`);
} finally {
  if (keep) console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
