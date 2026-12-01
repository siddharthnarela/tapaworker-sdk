/**
 * Registry commands. Token storage (login/logout/whoami) works today; everything that talks to the registry
 * says plainly that the registry is not available yet and exits with code 2. Nothing is faked.
 */
import type { Command } from "commander";
import { password, isCancel } from "@clack/prompts";
import { activeProfile, validateProfileName } from "../lib/config.js";
import { deleteToken, describeStore, fingerprint, readToken, storeToken, validateToken } from "../lib/credentials.js";
import { CliError, EXIT, c, interactive, out, printJson, sym, type GlobalOptions } from "../lib/ui.js";

export const REGISTRY_UNAVAILABLE =
  "The TapAworker registry is not available yet. This command will work when the registry launches.";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function unavailable(command: string, detail: string, opts: GlobalOptions): never {
  if (opts.json) {
    printJson({ ok: false, command, error: { code: "registry_unavailable", message: REGISTRY_UNAVAILABLE }, detail });
  } else {
    process.stderr.write(`${sym.warn} ${c.bold(`tapaworker ${command}`)}: ${REGISTRY_UNAVAILABLE}\n`);
    process.stderr.write(`  ${c.dim(detail)}\n`);
  }
  process.exit(EXIT.UNAVAILABLE);
}

export function registerRegistryCommands(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  program
    .command("login")
    .description("Store a registry token (from the developer portal) in the OS keychain")
    .option("--token [token]", "the token; omit the value to be prompted, or pipe it on stdin")
    .option("--token-stdin", "read the token from stdin (for CI)")
    .option("--profile <name>", "profile to store the token for")
    .addHelpText(
      "after",
      `
Tokens are created in the TapAworker developer portal. They are stored in the OS keychain, or in an encrypted
file (mode 600) under the config directory when no keychain is available. Tokens are never printed.

Examples:
  $ tapaworker login --token            # prompts without echoing
  $ echo "$TOKEN" | tapaworker login --token-stdin
`,
    )
    .action(async (o: { token?: string | boolean; tokenStdin?: boolean; profile?: string }, cmd: Command) => {
      const g = globals(cmd);
      const profile = validateProfileName(o.profile ?? activeProfile().name);
      let raw: string | undefined = typeof o.token === "string" ? o.token : undefined;
      if (raw === undefined && (o.tokenStdin || !process.stdin.isTTY)) raw = await readStdin();
      if (raw === undefined) {
        if (!interactive(g)) throw new CliError("No token given", { hint: "Pass --token <token> or pipe it: echo $TOKEN | tapaworker login --token-stdin" });
        const answer = await password({ message: "Paste your TapAworker token (input is hidden)", validate: (v) => (v && v.trim() ? undefined : "Token is required") });
        if (isCancel(answer)) throw new CliError("Cancelled", { exitCode: EXIT.FAILURE });
        raw = answer;
      }
      if (typeof o.token === "string" && !g.json) {
        process.stderr.write(c.dim("note: tokens passed as arguments can end up in shell history; prefer --token without a value or --token-stdin\n"));
      }
      const token = validateToken(raw);
      const store = await storeToken(profile, token);
      const fp = fingerprint(token);
      if (g.json) {
        printJson({ ok: true, profile, store, fingerprint: fp, registry_available: false });
        return;
      }
      out(g, `${sym.ok} Token stored for profile ${c.bold(profile)} in ${describeStore(store)} ${c.dim(`(${fp})`)}`);
      if (store === "encrypted-file") {
        out(g, c.dim("  No OS keychain was available, so an encrypted file was used. Set TAPAWORKER_CREDENTIALS_PASSPHRASE for stronger protection."));
      }
      out(g, c.dim("  The registry is not available yet, so the token has not been verified."));
    });

  program
    .command("logout")
    .description("Remove the stored registry token")
    .option("--profile <name>", "profile to log out of")
    .action(async (o: { profile?: string }, cmd: Command) => {
      const g = globals(cmd);
      const profile = validateProfileName(o.profile ?? activeProfile().name);
      const removed = await deleteToken(profile);
      if (g.json) return printJson({ ok: true, profile, removed });
      out(g, removed ? `${sym.ok} Token removed for profile ${c.bold(profile)}` : `${sym.info} No token was stored for profile ${c.bold(profile)}`);
      if (process.env.TAPAWORKER_TOKEN) out(g, c.dim("  TAPAWORKER_TOKEN is still set in your environment."));
    });

  program
    .command("whoami")
    .description("Show the active profile and whether a token is stored")
    .option("--profile <name>", "profile to show")
    .action(async (o: { profile?: string }, cmd: Command) => {
      const g = globals(cmd);
      const { name, profile } = activeProfile(o.profile);
      const stored = await readToken(name);
      if (g.json) {
        printJson({
          profile: name,
          base_url: profile.base_url,
          token_stored: Boolean(stored),
          store: stored?.store ?? null,
          fingerprint: stored ? fingerprint(stored.token) : null,
          registry_available: false,
          identity: null,
        });
      } else {
        out(g, `${c.dim("profile")}   ${name}`);
        out(g, `${c.dim("registry")}  ${profile.base_url}`);
        out(g, `${c.dim("token")}     ${stored ? `stored in ${describeStore(stored.store)} ${c.dim(`(${fingerprint(stored.token)})`)}` : c.yellow("none (run `tapaworker login --token`)")}`);
        out(g, "");
        out(g, `${sym.warn} The registry is not available yet, so your identity cannot be checked.${stored ? " Your token is stored and will be used when it launches." : ""}`);
      }
      process.exitCode = stored ? EXIT.OK : EXIT.FAILURE;
    });

  const later: Array<{ name: string; args?: string; description: string; options?: Array<[string, string]>; example: string }> = [
    { name: "publish", args: "[artifact]", description: "Upload a packaged resource (.tapaworker.tgz) to the registry for review", options: [["--channel <channel>", "release channel (e.g. beta)"]], example: "tapaworker publish dist/weather-tool-1.0.0.tapaworker.tgz" },
    { name: "search", args: "<query>", description: "Search Silo, TapAworker's resource library", options: [["--type <type>", "filter by resource type"]], example: 'tapaworker search "calendar booking"' },
    { name: "info", args: "<resource>", description: "Show a published resource's details", example: "tapaworker info weather-tool" },
    { name: "versions", args: "<resource>", description: "List a resource's published versions and their review status", example: "tapaworker versions weather-tool" },
    { name: "deploy", args: "<resource@version>", description: "Deploy a resource version to a workspace's Workers", options: [["--workspace <id>", "target workspace"], ["--department <id>", "limit to one department"]], example: "tapaworker deploy weather-tool@1.0.0 --workspace ws_acme" },
    { name: "deployment-status", args: "<deployment>", description: "Show the status of a deployment", example: "tapaworker deployment-status dep_123" },
    { name: "rollback", args: "<resource>", description: "Roll a workspace back to an earlier version", options: [["--to <version>", "version to roll back to"], ["--workspace <id>", "target workspace"]], example: "tapaworker rollback weather-tool --to 1.0.0 --workspace ws_acme" },
  ];
  for (const spec of later) {
    const cmd = program.command(`${spec.name}${spec.args ? ` ${spec.args}` : ""}`).description(`${spec.description} ${c.dim("(registry not available yet)")}`);
    for (const [flags, desc] of spec.options ?? []) cmd.option(flags, desc);
    cmd.addHelpText("after", `\n${REGISTRY_UNAVAILABLE}\nIt exits with code 2 until then.\n\nExample (once available):\n  $ ${spec.example}\n`);
    cmd.action((...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      unavailable(spec.name, `Nothing was sent anywhere. Build the artifact now with \`tapaworker package\`; publishing will use it.`, globals(command));
    });
  }
}
