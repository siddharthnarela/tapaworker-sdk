/** The `tapaworker` command tree. */
import { Command, CommanderError } from "commander";
import { registerConfigure } from "./commands/configure.js";
import { registerCreate } from "./commands/create.js";
import { registerDev } from "./commands/dev.js";
import { registerInspectCommands } from "./commands/inspect.js";
import { registerRegistryCommands } from "./commands/registry.js";
import { registerTestBuildCommands } from "./commands/test-build.js";
import { cliVersion } from "./lib/paths.js";
import { CliError, EXIT, c, formatError, printJson, setColor, sym, type GlobalOptions } from "./lib/ui.js";

export const DOCS_URL = "https://developers.tapaworker.in/docs";

export function globalsOf(cmd: Command): GlobalOptions {
  return cmd.optsWithGlobals() as GlobalOptions;
}

/** `tapaworker --help` lists commands in the order a developer meets them. */
const HELP_GROUPS: Array<[heading: string, commands: string[]]> = [
  ["Start:", ["create", "dev", "validate", "inspect", "docs"]],
  ["Build:", ["test", "build", "package"]],
  ["Publish:", ["publish", "status", "versions", "info", "search", "requests", "deprecate", "yank"]],
  ["Account:", ["login", "logout", "whoami", "configure"]],
];

export function createProgram(): Command {
  const program = new Command("tapaworker");
  program
    .description("Build, test and publish resources (tools, integrations, skills, workflows, connectors) for TapAworker Workers")
    .version(cliVersion(), "-v, --version", "print the CLI version")
    .option("--json", "machine-readable JSON output (for CI)")
    .option("-C, --project <dir>", "resource project directory (default: found by walking up from the current directory)")
    .option("--verbose", "more detail, including stack traces and test output")
    .option("--no-color", "disable colours")
    .showHelpAfterError(c.dim("(run with --help for usage)"))
    .configureOutput({
      // Commander's own errors (unknown command, missing argument) look like ours.
      outputError: (str, write) => write(`${sym.fail} ${str.replace(/^error: /, "")}`),
    })
    .configureHelp({
      sortSubcommands: false,
      showGlobalOptions: true,
      styleTitle: (s) => c.bold(s),
      styleCommandText: (s) => c.bold(s),
      styleSubcommandText: (s) => c.cyan(s),
      styleOptionText: (s) => c.cyan(s),
      styleArgumentText: (s) => c.cyan(s),
    })
    .addHelpText("beforeAll", (ctx) => (ctx.command === program ? `${c.cyan("◆")} ${c.bold("tapaworker")} ${c.dim(cliVersion())}\n` : ""))
    .addHelpText(
      "after",
      `
Examples:
  $ tapaworker create              start a project (asks a few questions)
  $ tapaworker dev                 watch + playground at http://localhost:4799
  $ tapaworker test                the standard test report (READY FOR REVIEW / NOT READY)
  $ tapaworker package             dist/<id>-<version>.tapaworker.tgz
  $ tapaworker login --token       store your developer token
  $ tapaworker publish --wait      upload for validation and review

Run "tapaworker <command> --help" for a command's options. Docs: ${DOCS_URL}
Exit codes: 0 ok, 1 failure, 2 not available, 64 usage.`,
    );

  registerCreate(program, globalsOf);
  registerDev(program, globalsOf);
  registerInspectCommands(program, globalsOf);
  registerTestBuildCommands(program, globalsOf);
  registerConfigure(program, globalsOf);
  registerRegistryCommands(program, globalsOf);

  // Group the help, in this order (Commander lists groups in the order their commands appear).
  const order = HELP_GROUPS.flatMap(([, names]) => names);
  const rank = (cmd: Command) => (order.includes(cmd.name()) ? order.indexOf(cmd.name()) : order.length);
  // `commands` is typed readonly but is Commander's own array; reordering it only changes the help.
  (program.commands as Command[]).sort((a, b) => rank(a) - rank(b));
  for (const [heading, names] of HELP_GROUPS) {
    for (const name of names) program.commands.find((cmd) => cmd.name() === name)?.helpGroup(heading);
  }
  program.commandsGroup("Account:").helpCommand("help [command]", "show help for a command");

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
  setColor(process.env.NO_COLOR ? false : undefined);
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
