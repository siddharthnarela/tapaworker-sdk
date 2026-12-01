// Renders every Python template with `tapaworker create` and builds it with `python -m build`, so a broken
// template pyproject.toml is caught in CI. Usage: node scripts/build-python-templates.mjs [--python <interpreter>]
// The interpreter needs the `build` package (requirements-dev.txt). Needs `npm run build` first.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "packages/cli/dist/bin.js");
const i = process.argv.indexOf("--python");
const python = i > 0 ? process.argv[i + 1] : process.env.TAPAWORKER_PYTHON ?? "python3";
const templates = readdirSync(join(ROOT, "templates/python")).filter((t) => existsSync(join(ROOT, "templates/python", t, "pyproject.toml")));
const work = mkdtempSync(join(tmpdir(), "tapaworker-pybuild-"));
const failures = [];
try {
  for (const t of templates) {
    const dir = join(work, t);
    const c = spawnSync(process.execPath, [CLI, "--no-color", "create", dir, "--language", "python", "--template", t, "--name", `CI ${t}`, "--id", `ci-${t}`, "--author", "CI"], { encoding: "utf8" });
    if (c.status !== 0) { failures.push(`${t}: tapaworker create failed: ${c.stderr || c.stdout}`); continue; }
    const b = spawnSync(python, ["-m", "build", dir, "--outdir", join(work, "dist")], { encoding: "utf8" });
    if (b.status !== 0) failures.push(`${t}: python -m build failed:\n${(b.stderr || b.stdout).split("\n").slice(-15).join("\n")}`);
    else console.log(`ok  ${t}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (templates.length === 0) failures.push("no Python templates found");
if (failures.length) {
  console.error(`\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\nBuilt all ${templates.length} Python templates.`);
