/** Turn a project into a runner target (bundling TypeScript first). */
import { join } from "node:path";
import type { ResolvedManifest } from "@tapaworker/manifest";
import type { RunnerTarget } from "@tapaworker/testing";
import { findPython } from "@tapaworker/testing";
import { bundle } from "./bundle.js";
import { CliError } from "./ui.js";

export const WORK_DIR = ".tapaworker";

export async function prepareTarget(projectDir: string, manifest: ResolvedManifest, purpose = "dev"): Promise<RunnerTarget> {
  const language = manifest.runtime?.language;
  if (!manifest.runtime || !language) {
    // Content-only skill: the TypeScript runner can still answer describe.
    return { projectDir, language: "typescript" };
  }
  if (language === "python") {
    return { projectDir, language: "python", python: findPython(projectDir) };
  }
  if (language !== "typescript") throw new CliError(`Unsupported runtime.language ${String(language)}`);
  const outfile = join(projectDir, WORK_DIR, purpose, "index.mjs");
  await bundle({ projectDir, entry: manifest.runtime.entry, outfile, nodeVersion: manifest.runtime.version, sourcemap: "inline" });
  return { projectDir, language: "typescript", bundle: outfile };
}
