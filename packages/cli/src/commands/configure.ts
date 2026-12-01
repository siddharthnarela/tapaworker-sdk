/** `tapaworker configure`: registry base URL and profiles. */
import type { Command } from "commander";
import { text, isCancel } from "@clack/prompts";
import {
  DEFAULT_BASE_URL,
  STAGING_BASE_URL,
  activeProfile,
  configDir,
  readConfig,
  validateBaseUrl,
  validateProfileName,
  writeConfig,
} from "../lib/config.js";
import { CliError, c, interactive, out, printJson, sym, table, type GlobalOptions } from "../lib/ui.js";

export function registerConfigure(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  program
    .command("configure")
    .description("Set the registry base URL and manage profiles")
    .option("--profile <name>", "profile to edit (created if missing)")
    .option("--base-url <url>", "registry API base URL")
    .option("--use", "make the profile the default")
    .option("--list", "list profiles")
    .addHelpText(
      "after",
      `
Settings are stored in ${configDir()}/config.json. Environment overrides: TAPAWORKER_PROFILE, TAPAWORKER_BASE_URL,
TAPAWORKER_CONFIG_DIR.

Examples:
  $ tapaworker configure --list
  $ tapaworker configure --profile staging --use        # built-in profile: ${STAGING_BASE_URL}
  $ tapaworker configure --profile local --base-url http://localhost:8004/registry
`,
    )
    .action(async (o: { profile?: string; baseUrl?: string; use?: boolean; list?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const cfg = readConfig();
      if (o.list || (!o.profile && !o.baseUrl && !o.use && !interactive(g))) {
        const current = activeProfile().name;
        if (g.json) return printJson({ current_profile: current, profiles: cfg.profiles, config_dir: configDir() });
        out(g, table([[c.dim(""), c.dim("profile"), c.dim("base url")], ...Object.entries(cfg.profiles).map(([n, p]) => [n === current ? c.green("*") : " ", n, p.base_url])]));
        return;
      }
      const name = validateProfileName(o.profile ?? cfg.current_profile);
      let baseUrl = o.baseUrl;
      if (!baseUrl && !o.use && interactive(g)) {
        const answer = await text({
          message: `Registry base URL for profile "${name}"`,
          initialValue: cfg.profiles[name]?.base_url ?? DEFAULT_BASE_URL,
          validate: (v) => {
            try {
              validateBaseUrl(v ?? "");
              return undefined;
            } catch (err) {
              return (err as Error).message;
            }
          },
        });
        if (isCancel(answer)) throw new CliError("Cancelled");
        baseUrl = answer;
      }
      cfg.profiles[name] = { base_url: baseUrl ? validateBaseUrl(baseUrl) : (cfg.profiles[name]?.base_url ?? DEFAULT_BASE_URL) };
      if (o.use) cfg.current_profile = name;
      const file = writeConfig(cfg);
      if (g.json) return printJson({ ok: true, profile: name, ...cfg.profiles[name], current_profile: cfg.current_profile, file });
      out(g, `${sym.ok} Profile ${c.bold(name)}: ${cfg.profiles[name]?.base_url}${cfg.current_profile === name ? c.dim(" (default)") : ""}`);
      out(g, c.dim(`  saved to ${file}`));
    });
}
