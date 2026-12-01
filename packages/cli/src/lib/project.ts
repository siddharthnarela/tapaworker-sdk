/** Locate and load the resource project for a command. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MANIFEST_FILENAME, findProjectRoot, loadProject, type LoadedProject } from "@tapaworker/manifest";
import { CliError } from "./ui.js";

export interface Project extends LoadedProject {
  manifestText: string;
}

/** Find the project from --project or by walking up from the current directory. */
export function locateProject(projectOption?: string): string {
  const start = resolve(projectOption ?? process.cwd());
  if (projectOption && !existsSync(start)) throw new CliError(`${projectOption} does not exist`);
  const root = findProjectRoot(start);
  if (!root) {
    throw new CliError(`No ${MANIFEST_FILENAME} found in ${start} or any parent directory`, {
      hint: "Run this inside a resource project, pass --project <dir>, or create one with `tapaworker create`.",
      code: "no_project",
    });
  }
  return root;
}

export function openProject(projectOption?: string): Project {
  const dir = locateProject(projectOption);
  const loaded = loadProject(dir);
  return { ...loaded, manifestText: readFileSync(loaded.manifestPath, "utf8") };
}

/** Open the project and fail with the validation errors when the manifest is invalid. */
export function requireValidProject(projectOption?: string): Project & { resolved: NonNullable<LoadedProject["resolved"]> } {
  const project = openProject(projectOption);
  if (!project.resolved) {
    const n = project.validation.errors.length;
    throw new CliError(`${MANIFEST_FILENAME} has ${n} error${n === 1 ? "" : "s"}`, {
      hint: "Run `tapaworker validate` to see them.",
      code: "manifest_invalid",
    });
  }
  return project as Project & { resolved: NonNullable<LoadedProject["resolved"]> };
}
