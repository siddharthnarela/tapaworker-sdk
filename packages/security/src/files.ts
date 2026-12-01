import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { SourceFile } from "./types.js";

/** Directories never scanned in a project: dependencies, build output, VCS and caches. */
const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", "coverage", ".venv", "venv", "env", "__pycache__",
  ".mypy_cache", ".ruff_cache", ".pytest_cache", ".tox", ".nox", ".tapaworker", ".turbo", ".next", ".cache",
]);

/** Files that are not source but still worth a secret scan. */
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|tar|whl|woff2?|ttf|otf|eot|mp[34]|wav|so|dylib|dll|exe|bin|pyc|class|jar|sqlite|db)$/i;
const MAX_FILE_BYTES = 1024 * 1024;

/** Test files and fixtures are scanned for secrets only; static runtime rules skip them. */
export function isTestPath(p: string): boolean {
  return (
    /(^|\/)(tests?|__tests__|__mocks__|fixtures?|spec)\//.test(p) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) ||
    /(^|\/)test_[^/]*\.py$/.test(p) ||
    /_test\.py$/.test(p) ||
    /(^|\/)conftest\.py$/.test(p)
  );
}

export function isTextBuffer(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

export function toPosix(p: string): string {
  return p.split(sep).join("/");
}

export async function collectProjectFiles(root: string): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  async function walk(dir: string): Promise<void> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    names.sort();
    for (const name of names) {
      const abs = join(dir, name);
      let st;
      try {
        st = await lstat(abs); // lstat: never follow symlinks out of the project
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name) || name.endsWith(".egg-info")) continue;
        await walk(abs);
        continue;
      }
      if (!st.isFile() || st.size > MAX_FILE_BYTES || BINARY_EXT.test(name)) continue;
      const buf = await readFile(abs);
      if (!isTextBuffer(buf)) continue;
      const rel = toPosix(relative(root, abs));
      out.push({ path: rel, content: buf.toString("utf8"), isTest: isTestPath(rel) });
    }
  }
  await walk(root);
  return out;
}

export function isSourceFor(path: string, language: "typescript" | "python" | undefined): "typescript" | "python" | undefined {
  if (/\.(m|c)?(t|j)sx?$/.test(path) && !path.endsWith(".d.ts")) return language === "python" ? undefined : "typescript";
  if (/\.py$/.test(path)) return language === "typescript" ? undefined : "python";
  return undefined;
}
