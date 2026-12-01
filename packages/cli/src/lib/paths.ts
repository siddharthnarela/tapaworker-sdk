/** Locations of the CLI's own files and dependencies (works from the monorepo and from an npm install). */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** packages/cli (or the installed @tapaworker/cli directory). */
export const cliRoot = join(here, "..", "..");

export function cliVersion(): string {
  return (JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8")) as { version: string }).version;
}

/** The repository root when running from a source checkout, else undefined. */
export function repoRoot(): string | undefined {
  const candidate = join(cliRoot, "..", "..");
  return existsSync(join(candidate, "spec", "manifest.schema.json")) && existsSync(join(candidate, "packages", "cli")) ? candidate : undefined;
}

/** Directory with templates/<language>/<template>. */
export function templatesDir(): string {
  if (process.env.TAPAWORKER_TEMPLATES_DIR) return process.env.TAPAWORKER_TEMPLATES_DIR;
  const repo = repoRoot();
  if (repo && existsSync(join(repo, "templates"))) return join(repo, "templates");
  return join(cliRoot, "templates");
}

/**
 * node_modules directories that hold the CLI's copies of the SDK packages and zod. esbuild falls back to them
 * when a project has not run `npm install`, so templates work out of the box.
 */
export function fallbackNodePaths(): string[] {
  const dirs = new Set<string>();
  const add = (req: NodeJS.Require, pkg: string) => {
    for (const p of req.resolve.paths(pkg) ?? []) {
      if (existsSync(join(p, pkg, "package.json"))) {
        dirs.add(p);
        return;
      }
    }
  };
  for (const pkg of ["@tapaworker/resource-sdk", "@tapaworker/testing", "@tapaworker/manifest", "zod"]) add(require, pkg);
  // zod (and friends) as seen from the SDK, in case npm nested them.
  try {
    const sdkReq = createRequire(require.resolve("@tapaworker/resource-sdk/package.json"));
    for (const pkg of ["zod", "ajv", "ajv-formats"]) add(sdkReq, pkg);
    const testingReq = createRequire(require.resolve("@tapaworker/testing/package.json"));
    for (const pkg of ["yaml", "@tapaworker/manifest"]) add(testingReq, pkg);
  } catch {
    /* not resolvable; the project must install its dependencies */
  }
  return [...dirs];
}

/** Spec files bundled with @tapaworker/manifest (for test processes whose bundles cannot find them). */
export function manifestSpecDir(): string {
  return join(dirname(require.resolve("@tapaworker/manifest/package.json")), "spec");
}

/** The local Python SDK in a source checkout (used to install it into project venvs during development). */
export function localPythonSdk(): string | undefined {
  const repo = repoRoot();
  const p = repo ? join(repo, "packages", "python-sdk") : undefined;
  return p && existsSync(p) ? p : undefined;
}
