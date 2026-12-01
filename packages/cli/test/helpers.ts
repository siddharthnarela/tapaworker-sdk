import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const BIN = join(__dirname, "..", "dist", "bin.js");
export const REPO = join(__dirname, "..", "..", "..");

export function tmp(prefix = "tw-cli-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  json<T = Record<string, unknown>>(): T;
}

/** Run the built CLI with an isolated config directory and the file-based token store. */
export function tw(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number } = {}): Run {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: opts.cwd ?? process.cwd(),
    input: opts.input ?? "",
    encoding: "utf8",
    timeout: opts.timeout ?? 600_000,
    env: { ...process.env, NO_COLOR: "1", CI: "1", TAPAWORKER_KEYRING: "file", ...opts.env },
  });
  return {
    code: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    json<T>() {
      return JSON.parse(r.stdout) as T;
    },
  };
}
