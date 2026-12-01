/** The `tapaworker` command tree. */
import { Command, CommanderError } from "commander";
import { registerConfigure } from "./commands/configure.js";
import { registerCreate } from "./commands/create.js";
import { registerDev } from "./commands/dev.js";
import { registerInspectCommands } from "./commands/inspect.js";
import { registerRegistryCommands } from "./commands/registry.js";
import { registerTestBuildCommands } from "./commands/test-build.js";
import { cliVersion } from "./lib/paths.js";
import { CliError, EXIT, c, formatError, printJson, type GlobalOptions } from "./lib/ui.js";

export function globalsOf(cmd: Command): GlobalOptions {
  return cmd.optsWithGlobals() as GlobalOptions;
}

export function createProgram(): Command {
  const program = new Command("tapaworker");
  program
    .description("Build, test and package resources (tools, integrations, skills, workflows, connectors) for TapAworker Workers")
    .version(cliVersion(), "-v, --version", "print the CLI version")
    .option("--json", "machine-readable JSON output (for CI)")
    .option("-C, --project <dir>", "resource project directory (default: found by walking up from the current directory)")
    .option("--verbose", "more detail, including stack traces and test output")
    .option("--no-color", "disable colours")
    .showHelpAfterError(c.dim("(run with --help for usage)"))
    .configureHelp({ sortSubcommands: false, showGlobalOptions: true })
    .addHelpText(
      "after",
      `
Getting started:
  $ tapaworker create              scaffold a resource (TypeScript or Python)
  $ tapaworker dev                 watch + playground at http://localhost:4799
  $ tapaworker test                standard test report (READY FOR REVIEW / NOT READY)
  $ tapaworker package             dist/<id>-<version>.tapaworker.tgz
  $ tapaworker login --token       store your developer token (from TapAworker staff)
  $ tapaworker publish --wait      upload for validation and review

Run "tapaworker <command> --help" for details. Exit codes: 0 ok, 1 failure, 2 not available, 64 usage.`,
    );

  registerCreate(program, globalsOf);
  registerDev(program, globalsOf);
  registerInspectCommands(program, globalsOf);
  registerTestBuildCommands(program, globalsOf);
  registerConfigure(program, globalsOf);
  registerRegistryCommands(program, globalsOf);

  const override = (cmd: Command): void => {
    cmd.exitOverride();
    for (const sub of cmd.commands) override(sub);
  };
  override(program);
  return program;
}

/** Run the CLI; resolves to the exit code. */
export async function main(argv: string[] = process.argv): Promise<number> {
  if (argv.includes("--no-color") || process.env.NO_COLOR) process.env.NO_COLOR = "1";
  const program = createProgram();
  const json = argv.includes("--json");
  try {
    await program.parseAsync(argv);
    return typeof process.exitCode === "number" ? process.exitCode : EXIT.OK;
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.code === "commander.helpDisplayed" || err.code === "commander.version" || err.code === "commander.help") return EXIT.OK;
      if (json) printJson({ ok: false, error: { code: "usage", message: err.message } });
      return EXIT.USAGE;
    }
    const verbose = argv.includes("--verbose");
    if (json) {
      printJson({ ok: false, error: { code: err instanceof CliError ? err.code : "error", message: (err as Error).message, ...(err instanceof CliError && err.hint ? { hint: err.hint } : {}) } });
    } else {
      process.stderr.write(formatError(err, verbose) + "\n");
    }
    return err instanceof CliError ? err.exitCode : EXIT.FAILURE;
  }
}
