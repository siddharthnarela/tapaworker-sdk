/** `tapaworker test`, `tapaworker build`, `tapaworker package`. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Command } from "commander";
import { spinner } from "@clack/prompts";
import { formatReport } from "@tapaworker/testing";
import { buildProject, packageProject } from "../lib/artifact.js";
import { WORK_DIR } from "../lib/runtime.js";
import { runTestSuite } from "../lib/test-suite.js";
import { EXIT, c, duration, heading, interactive, out, printJson, sym, type GlobalOptions } from "../lib/ui.js";

function progressReporter(g: GlobalOptions): { update(msg: string): void; stop(): void } {
  if (!interactive(g)) {
    return {
      update: (msg) => {
        if (g.verbose && !g.json) process.stderr.write(c.dim(`  ${msg}\n`));
      },
      stop: () => undefined,
    };
  }
  const s = spinner();
  let started = false;
  return {
    update(msg) {
      if (!started) {
        s.start(msg);
        started = true;
      } else s.message(msg);
    },
    stop() {
      if (started) s.clear();
    },
  };
}

const rel = (p: string) => relative(process.cwd(), p) || p;

export function registerTestBuildCommands(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  program
    .command("test")
    .description("Run the standard test suite: manifest, actions, inputs, outputs, permissions, security and your tests")
    .option("--action <id>", "only check this action (and unit tests whose name matches it)")
    .option("--offline", "skip dependency audits that need network access")
    .option("--skip-unit", "do not run the project's own tests")
    .option("--report <file>", "where to write the JSON report", `${WORK_DIR}/test-results.json`)
    .addHelpText(
      "after",
      `
Sections: Manifest Validation, Action Registration, Input Validation, Output Validation, Permission Validation,
Security Checks, Execution Tests. Exit code 0 when the result is READY FOR REVIEW, 1 otherwise.

TypeScript tests (tests/**/*.test.ts) run with node:test; Python tests run with pytest.
`,
    )
    .action(async (o: { action?: string; offline?: boolean; skipUnit?: boolean; report: string }, cmd: Command) => {
      const g = globals(cmd);
      const started = Date.now();
      const p = progressReporter(g);
      let result;
      try {
        result = await runTestSuite({
          ...(g.project ? { project: g.project } : {}),
          ...(o.action ? { action: o.action } : {}),
          offline: o.offline ?? false,
          skipUnit: o.skipUnit ?? false,
          onProgress: (m) => p.update(m),
        });
      } finally {
        p.stop();
      }
      const reportPath = join(result.projectDir, o.report);
      mkdirSync(dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, JSON.stringify(result.report, null, 2) + "\n");
      if (g.json) printJson(result.report);
      else {
        heading(g, "test", `${result.report.resource.id}@${result.report.resource.version}`);
        out(g);
        if (g.verbose && result.unit?.output) {
          out(g, c.dim(result.unit.output.trim()));
          out(g);
        }
        out(g, formatReport(result.report, { colors: c, ...(g.verbose ? { verbose: true } : {}) }));
        out(g, c.dim(`\nReport: ${rel(reportPath)} · ${duration(Date.now() - started)}`));
      }
      process.exitCode = result.report.result === "READY_FOR_REVIEW" ? EXIT.OK : EXIT.FAILURE;
    });

  program
    .command("build")
    .description("Build the code bundle and artifact contents into .tapaworker/build/artifact")
    .option("--host-platform", "Python: install dependencies for this machine instead of the Lambda platform")
    .option("--arch <arch>", "Python: Lambda architecture for vendored wheels (x86_64 or arm64)", "x86_64")
    .addHelpText("after", "\nTypeScript is bundled with esbuild into code/index.mjs. Python sources are copied and dependencies vendored into code/vendor.\nRun `tapaworker package` to test and produce dist/<id>-<version>.tapaworker.tgz.\n")
    .action(async (o: { hostPlatform?: boolean; arch: "x86_64" | "arm64" }, cmd: Command) => {
      const g = globals(cmd);
      const started = Date.now();
      const p = progressReporter(g);
      let built;
      try {
        built = await buildProject({ ...(g.project ? { project: g.project } : {}), hostPlatform: o.hostPlatform ?? false, arch: o.arch, onProgress: (m) => p.update(m) });
      } finally {
        p.stop();
      }
      if (g.json) return printJson({ ok: true, staging_dir: built.stagingDir, id: built.manifest.id, version: built.manifest.version, language: built.language });
      out(g, `${sym.ok} Built ${c.bold(`${built.manifest.id}@${built.manifest.version}`)} ${c.dim(`(${built.language}, ${duration(Date.now() - started)})`)}`);
      out(g, c.dim(`  ${rel(built.stagingDir)}`));
      out(g, `  Next: ${c.bold("tapaworker package")}`);
    });

  program
    .command("package")
    .description("Test and package the resource into dist/<id>-<version>.tapaworker.tgz")
    .option("--skip-tests", "do not run tests (the report then says NOT_READY)")
    .option("--allow-not-ready", "write the artifact even if tests fail")
    .option("--offline", "skip dependency audits that need network access")
    .option("--out-dir <dir>", "output directory (default: <project>/dist)")
    .option("--host-platform", "Python: install dependencies for this machine instead of the Lambda platform")
    .option("--arch <arch>", "Python: Lambda architecture for vendored wheels (x86_64 or arm64)", "x86_64")
    .addHelpText("after", "\nSet SOURCE_DATE_EPOCH for byte-identical builds (every timestamp and file mtime uses it).\n")
    .action(async (o: { skipTests?: boolean; allowNotReady?: boolean; offline?: boolean; outDir?: string; hostPlatform?: boolean; arch: "x86_64" | "arm64" }, cmd: Command) => {
      const g = globals(cmd);
      const started = Date.now();
      const p = progressReporter(g);
      let res;
      try {
        res = await packageProject({
          ...(g.project ? { project: g.project } : {}),
          skipTests: o.skipTests ?? false,
          allowNotReady: o.allowNotReady ?? false,
          offline: o.offline ?? false,
          hostPlatform: o.hostPlatform ?? false,
          arch: o.arch,
          ...(o.outDir ? { outDir: o.outDir } : {}),
          onProgress: (m) => p.update(m),
        });
      } finally {
        p.stop();
      }
      if (g.json) {
        return printJson({ ok: true, artifact: res.artifactPath, content_digest: res.contentDigest, result: res.report.result, files: res.files });
      }
      const size = res.files.reduce((n, f) => n + f.size, 0);
      out(g, `${sym.ok} Packaged ${c.bold(`${res.manifest.id}@${res.manifest.version}`)} ${c.dim(`(${duration(Date.now() - started)})`)}`);
      out(g, `  ${c.cyan(rel(res.artifactPath))}`);
      out(g, c.dim(`  ${res.files.length} files, ${(size / 1024).toFixed(1)} KiB uncompressed`));
      out(g, c.dim(`  content digest ${res.contentDigest}`));
      out(g, `  Tests: ${res.report.result === "READY_FOR_REVIEW" ? c.green("READY FOR REVIEW") : c.red("NOT READY")}`);
      if (res.report.result !== "READY_FOR_REVIEW") process.exitCode = EXIT.FAILURE;
    });
}
