// After tsc: make the bin executable and copy templates/ into the package (renaming .gitignore so npm keeps it).
import { chmodSync, cpSync, existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
chmodSync(join(pkg, "dist", "bin.js"), 0o755);

const source = join(pkg, "..", "..", "templates");
const target = join(pkg, "templates");
if (existsSync(source)) {
  rmSync(target, { recursive: true, force: true });
  const skip = /(^|[\\/])(node_modules|\.venv|__pycache__|\.pytest_cache|dist|\.tapaworker)([\\/]|$)/;
  cpSync(source, target, { recursive: true, filter: (p) => !skip.test(p.slice(source.length)) });
  const rename = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) rename(full);
      else if (name === ".gitignore") renameSync(full, join(dir, "_gitignore"));
    }
  };
  rename(target);
}
