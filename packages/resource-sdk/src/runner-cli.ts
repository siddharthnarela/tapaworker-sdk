#!/usr/bin/env node
/**
 * tapaworker-runner: the TypeScript implementation of the local runner protocol (SPEC.md section 4).
 *
 *   echo '{"protocol":"tapaworker.describe/1"}' | tapaworker-runner --project .
 */
import { resolve } from "node:path";
import { runStdio, type RunnerOptions } from "./runner.js";
import { SDK_VERSION } from "./version.js";

const HELP = `tapaworker-runner ${SDK_VERSION}

Reads one tapaworker.invoke/1 or tapaworker.describe/1 request (JSON) from stdin and writes one JSON
response to stdout. Logs go to stderr. Exit code 0 whenever a response was written.

Usage:
  tapaworker-runner [--project <dir>] [--bundle <file.mjs>] [--manifest <manifest.json>] [--mocks <file>]

Options:
  --project <dir>       Project root (default: current directory)
  --bundle <file>       Pre-built JS bundle of the entry module (default: runtime.entry)
  --manifest <file>     Resolved manifest JSON (an artifact's manifest.json) instead of tapaworker.resource.yaml
  --mocks <file>        Local mocks file (default: <project>/tapaworker.mocks.json, only for env "local")
  -h, --help            Show this help
  -v, --version         Show the version
`;

function parseArgs(argv: string[]): RunnerOptions | "help" | "version" {
  const opts: RunnerOptions = { projectDir: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [flag, inline] = arg.includes("=") ? (arg.split(/=(.*)/s, 2) as [string, string]) : [arg, undefined];
    const value = () => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === "") throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "-h":
      case "--help":
        return "help";
      case "-v":
      case "--version":
        return "version";
      case "--project":
        opts.projectDir = resolve(value());
        break;
      case "--bundle":
        opts.bundle = resolve(value());
        break;
      case "--manifest":
        opts.manifestFile = resolve(value());
        break;
      case "--mocks":
        opts.mocksFile = resolve(value());
        break;
      default:
        throw new Error(`Unknown option ${arg}. Run tapaworker-runner --help.`);
    }
  }
  return opts;
}

try {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === "help") process.stdout.write(HELP);
  else if (parsed === "version") process.stdout.write(SDK_VERSION + "\n");
  else await runStdio(parsed);
} catch (err) {
  process.stderr.write(`tapaworker-runner: ${(err as Error).message}\n`);
  process.exitCode = 1;
}
