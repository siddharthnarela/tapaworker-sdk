/** Project detection and loading. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveManifest, type ResolvedManifest } from "./resolve.js";
import { parseSource } from "./source.js";
import { MANIFEST_FILENAME, validateManifest, type ValidationResult } from "./validate.js";

export type Language = "typescript" | "python";

/** Walk up from `start` to the nearest directory containing tapaworker.resource.yaml. */
export function findProjectRoot(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  if (existsSync(dir) && statSync(dir).isFile()) dir = dirname(dir);
  for (;;) {
    if (existsSync(join(dir, MANIFEST_FILENAME))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Language from the manifest's runtime, else from project files (package.json / pyproject.toml). */
export function detectLanguage(projectDir: string, manifest?: { runtime?: { language?: string } }): Language | undefined {
  const declared = manifest?.runtime?.language;
  if (declared === "typescript" || declared === "python") return declared;
  if (existsSync(join(projectDir, "pyproject.toml")) || existsSync(join(projectDir, "requirements.txt"))) return "python";
  if (existsSync(join(projectDir, "package.json")) || existsSync(join(projectDir, "tsconfig.json"))) return "typescript";
  return undefined;
}

export interface LoadedProject {
  dir: string;
  manifestPath: string;
  validation: ValidationResult;
  /** Present when the manifest is valid. */
  resolved: ResolvedManifest | undefined;
  language: Language | undefined;
}

/** Load, validate (project mode) and resolve the manifest of the project at `dir`. */
export function loadProject(dir: string): LoadedProject {
  const root = resolve(dir);
  const manifestPath = join(root, MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`No ${MANIFEST_FILENAME} in ${root}`);
  }
  const source = parseSource(readFileSync(manifestPath, "utf8"), MANIFEST_FILENAME);
  const validation = validateManifest(source, { file: MANIFEST_FILENAME, projectDir: root });
  const resolved =
    validation.valid && validation.manifest
      ? resolveManifest(validation.manifest, { projectDir: root, schemaFiles: validation.schemaFiles })
      : undefined;
  return { dir: root, manifestPath, validation, resolved, language: detectLanguage(root, validation.manifest as never) };
}
