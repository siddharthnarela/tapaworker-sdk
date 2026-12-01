import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { formatReport } from "./report.js";
import { scan } from "./scan.js";
import type { CheckId, Language, Severity } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `tapaworker-security ${VERSION}
Security checks for a TapAworker resource project or packaged artifact.

Usage
  tapaworker-security [path] [options]

  path                 project directory (default: .) or a dist/<id>-<version>.tapaworker.tgz

Options
  --json               print the JSON report instead of the summary
  --out <file>         also write the JSON report to <file>
  --checks <list>      comma-separated: secrets,static,manifest,dependencies (default: all)
  --language <lang>    typescript | python (default: runtime.language from the manifest)
  --allowlist <file>   allowlist file (default: .tapaworker-security.yaml in the project)
  --strict             fail when a check was skipped or errored (for CI)
  --offline            skip dependency audits (recorded as skipped, never as passed)
  --min-severity <s>   hide findings below block | warn | info in the summary (default: info)
  --no-color           disable colours
  -v, --version        print the version
  -h, --help           show this help

Exit codes
  0  no block findings (and, with --strict, every check ran)
  1  at least one block finding (or an incomplete scan with --strict)
  2  usage error or the scan could not run`;

export interface CliIO {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  isTTY: boolean;
}

const defaultIO: CliIO = {
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
  isTTY: process.stdout.isTTY === true,
};

/** Run the CLI and return its exit code (0 passed, 1 failed, 2 usage or runtime error). */
export async function main(argv: string[], io: CliIO = defaultIO): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        out: { type: "string" },
        checks: { type: "string" },
        language: { type: "string" },
        allowlist: { type: "string" },
        strict: { type: "boolean" },
        offline: { type: "boolean" },
        "min-severity": { type: "string" },
        "no-color": { type: "boolean" },
        version: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (e) {
    io.stderr(`${(e as Error).message}\n\n${HELP}\n`);
    return 2;
  }
  if (values.help) { io.stdout(`${HELP}\n`); return 0; }
  if (values.version) { io.stdout(`${VERSION}\n`); return 0; }
  if (positionals.length > 1) { io.stderr(`expected one path, got ${positionals.length}\n`); return 2; }

  const valid: CheckId[] = ["secrets", "static", "manifest", "dependencies"];
  let checks: CheckId[] | undefined;
  if (typeof values.checks === "string") {
    checks = values.checks.split(",").map((s) => s.trim()).filter(Boolean) as CheckId[];
    const bad = checks.filter((c) => !valid.includes(c));
    if (bad.length) { io.stderr(`unknown check(s): ${bad.join(", ")} (valid: ${valid.join(", ")})\n`); return 2; }
  }
  const language = values.language as string | undefined;
  if (language && language !== "typescript" && language !== "python") {
    io.stderr(`--language must be typescript or python\n`);
    return 2;
  }
  const min = values["min-severity"] as string | undefined;
  if (min && !["block", "warn", "info"].includes(min)) { io.stderr(`--min-severity must be block, warn or info\n`); return 2; }

  const target = positionals[0] ?? ".";
  let report;
  try {
    report = await scan(target, {
      ...(checks ? { checks } : {}),
      ...(language ? { language: language as Language } : {}),
      ...(typeof values.allowlist === "string" ? { allowlistFile: values.allowlist } : {}),
      strict: values.strict === true,
      offline: values.offline === true,
    });
  } catch (e) {
    io.stderr(`tapaworker-security: ${(e as Error).message}\n`);
    return 2;
  }
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (typeof values.out === "string") await writeFile(values.out, json);
  if (values.json) io.stdout(json);
  else {
    const color = values["no-color"] !== true && !process.env.NO_COLOR && io.isTTY;
    io.stdout(`${formatReport(report, { color, ...(min ? { minSeverity: min as Severity } : {}) })}\n`);
  }
  return report.summary.passed ? 0 : 1;
}
