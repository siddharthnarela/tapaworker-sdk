// Regenerates repo-templates/typescript and repo-templates/python: a starter project from the CLI's
// basic-tool template, plus the files in _overlay/ (GitHub workflow, Dependabot, README badges).
// Run after changing a template or the overlay:  node repo-templates/build.mjs   (needs `npm run build`)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CLI = join(HERE, "..", "packages/cli/dist/bin.js");
if (!existsSync(CLI)) {
  console.error("Build the CLI first: npm run build");
  process.exit(2);
}

const LANGS = {
  typescript: {
    rename: " and `name` in `package.json`",
    install: "Run `npm install` and commit `package-lock.json`: CI installs with `npm ci`, and the dependency audit needs the lockfile.",
  },
  python: {
    rename: "",
    install: "Create a virtualenv and install: `python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt tapaworker-testing`.",
  },
};

for (const [lang, text] of Object.entries(LANGS)) {
  const out = join(HERE, lang);
  rmSync(out, { recursive: true, force: true });
  const r = spawnSync(process.execPath, [CLI, "--no-color", "create", out, "--language", lang, "--template", "basic-tool",
    "--name", "My resource", "--id", "my-resource", "--author", "Your name"], { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
  cpSync(join(HERE, "_overlay", lang), out, { recursive: true });
  const header = readFileSync(join(HERE, "_overlay", "README.header.md"), "utf8")
    .replace("__LANGUAGE__", lang === "typescript" ? "TypeScript" : "Python")
    .replace("__RENAME_HINT__", text.rename)
    .replace("__INSTALL_STEP__", text.install);
  const readme = join(out, "README.md");
  writeFileSync(readme, header + readFileSync(readme, "utf8"));
  console.log(`wrote ${out}`);
}
