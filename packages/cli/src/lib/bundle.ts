/** esbuild bundling of TypeScript resources (entry module and test files). */
import { mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import * as esbuild from "esbuild";
import { fallbackNodePaths } from "./paths.js";
import { CliError } from "./ui.js";

export interface BundleOptions {
  projectDir: string;
  entry: string;
  outfile: string;
  /** Node.js major version from runtime.version ("20" or "22"). */
  nodeVersion?: string;
  /** "external" writes a .map file, "inline" embeds it, false disables. */
  sourcemap?: "external" | "inline" | false;
  /** Modules to leave unbundled. */
  external?: string[];
  /** Minify (artifact builds). Names are kept so stack traces stay readable. */
  minify?: boolean;
}

const REQUIRE_SHIM =
  "import { createRequire as __tapaworkerCreateRequire } from 'node:module'; const require = __tapaworkerCreateRequire(import.meta.url);";

export async function bundle(opts: BundleOptions): Promise<esbuild.Metafile> {
  mkdirSync(dirname(opts.outfile), { recursive: true });
  try {
    const result = await esbuild.build({
      entryPoints: [join(opts.projectDir, opts.entry)],
      absWorkingDir: opts.projectDir,
      outfile: opts.outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      target: `node${opts.nodeVersion ?? "20"}`,
      sourcemap: opts.sourcemap === false ? false : opts.sourcemap === "inline" ? "inline" : "external",
      sourcesContent: true,
      metafile: true,
      legalComments: "eof",
      logLevel: "silent",
      nodePaths: fallbackNodePaths(),
      banner: { js: REQUIRE_SHIM },
      external: opts.external ?? [],
      minify: opts.minify ?? false,
      keepNames: opts.minify ?? false,
      // Deterministic output: no timestamps or absolute paths end up in the bundle.
      charset: "utf8",
    });
    return result.metafile;
  } catch (err) {
    const failure = err as esbuild.BuildFailure;
    if (Array.isArray(failure.errors) && failure.errors.length > 0) {
      const first = failure.errors[0] as esbuild.Message;
      const loc = first.location ? `${first.location.file}:${first.location.line}:${first.location.column + 1}` : relative(process.cwd(), opts.entry);
      const more = failure.errors.length > 1 ? ` (+${failure.errors.length - 1} more)` : "";
      let hint = "Fix the error, then run the command again.";
      if (/Could not resolve "([^"]+)"/.test(first.text)) hint = "Run `npm install` in the project, or check the import path.";
      throw new CliError(`Build failed at ${loc}: ${first.text}${more}`, { hint, code: "build_failed" });
    }
    throw err;
  }
}
