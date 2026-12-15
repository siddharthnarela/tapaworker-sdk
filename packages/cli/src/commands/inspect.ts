/** `tapaworker validate`, `tapaworker inspect` and `tapaworker docs`. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Command } from "commander";
import { generateDocs, permissionVocabulary, validateManifestFile } from "@tapaworker/manifest";
import { requireValidProject, locateProject } from "../lib/project.js";
import { CliError, EXIT, c, header, nextSteps, out, printJson, renderIssues, result as resultLine, sym, table, type GlobalOptions } from "../lib/ui.js";

export function registerInspectCommands(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  program
    .command("validate")
    .description("Validate tapaworker.resource.yaml: schema, semantic rules and referenced files")
    .argument("[manifest]", "manifest file (default: the project's tapaworker.resource.yaml)")
    .option("--strict", "treat warnings as errors")
    .option("--no-files", "do not check referenced files (manifest-only mode)")
    .addHelpText("after", "\nExit code 0 when valid, 1 when there are errors (or warnings with --strict).\n")
    .action((file: string | undefined, o: { strict?: boolean; files?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const path = file ? resolve(file) : join(locateProject(g.project), "tapaworker.resource.yaml");
      let result;
      try {
        result = validateManifestFile(path, { project: o.files !== false });
      } catch (err) {
        throw new CliError(`Cannot read ${path}: ${(err as Error).message}`);
      }
      const failed = result.errors.length > 0 || (o.strict && result.warnings.length > 0);
      if (g.json) {
        printJson({ valid: !failed, file: relative(process.cwd(), path) || path, errors: result.errors, warnings: result.warnings });
      } else {
        header(g, "validate", relative(process.cwd(), path) || path);
        const text = result.source?.text;
        if (result.errors.length) out(g, renderIssues(result.errors, text) + "\n");
        if (result.warnings.length) out(g, renderIssues(result.warnings, text, { frames: g.verbose ?? false }) + "\n");
        const m = result.manifest as { id?: string; version?: string; actions?: unknown[] } | undefined;
        const counts = `${result.errors.length} error${result.errors.length === 1 ? "" : "s"}, ${result.warnings.length} warning${result.warnings.length === 1 ? "" : "s"}`;
        if (failed) resultLine(g, false, c.red("Invalid"), counts);
        else resultLine(g, result.warnings.length ? "warn" : true, `${c.green("Valid")} ${c.bold(`${m?.id ?? ""}@${m?.version ?? ""}`)}`, `${m?.actions?.length ?? 0} action${m?.actions?.length === 1 ? "" : "s"} · ${counts}`);
        nextSteps(
          g,
          failed
            ? [["tapaworker validate", "again after fixing the lines above"]]
            : [
                ["tapaworker dev", "try the actions in the playground"],
                ["tapaworker test", "the standard test report"],
              ],
        );
      }
      process.exitCode = failed ? EXIT.FAILURE : EXIT.OK;
    });

  program
    .command("inspect")
    .description("Show the resolved manifest: actions, permissions, network and configuration")
    .option("--resolved", "print the full resolved manifest JSON (defaults applied, schemas inlined)")
    .action((o: { resolved?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const p = requireValidProject(g.project);
      const m = p.resolved;
      if (g.json || o.resolved) return printJson(m);
      const vocab = permissionVocabulary();
      header(g, "inspect", `${m.id}@${m.version}`);
      out(g, `${c.bold(m.name)}  ${c.dim(m.type)}`);
      out(g, c.dim(m.description));
      out(g);
      out(g, table([
        [c.dim("runtime"), m.runtime ? `${m.runtime.language} ${m.runtime.version}  ${c.dim(`${m.runtime.entry} (export ${m.runtime.export})`)}` : "none (content-only)"],
        [c.dim("author"), `${m.author.name}${m.author.email ? ` <${m.author.email}>` : ""}`],
        [c.dim("license"), m.license],
        [c.dim("execution"), `timeout ${m.execution.timeout_seconds} s, memory ${m.execution.memory_mb} MB, retries ${m.execution.retries.max} (${m.execution.retries.backoff})`],
        [c.dim("auth"), m.auth.type + (m.auth.oauth2 ? ` (${m.auth.oauth2.provider}: ${m.auth.oauth2.scopes.join(" ")})` : "")],
      ], ""));
      out(g);
      out(g, c.bold("Permissions"));
      out(g, m.permissions.length ? table(m.permissions.map((perm) => [perm, riskColor(vocab[perm]?.risk ?? "?"), c.dim(vocab[perm]?.description ?? "")])) : c.dim("  none"));
      out(g, c.bold("Network"));
      out(g, m.network.allow.length ? `  ${m.network.allow.join(", ")}` : c.dim("  no internet access"));
      out(g, c.bold("Configuration"));
      const cfg = [...m.configuration.required.map((e) => ({ ...e, req: true })), ...m.configuration.optional.map((e) => ({ ...e, req: false }))];
      out(g, cfg.length ? table(cfg.map((e) => [e.key, e.req ? "required" : c.dim("optional"), e.secret ? c.yellow("secret") : "", c.dim(e.description)])) : c.dim("  none"));
      out(g, c.bold(`Actions (${m.actions?.length ?? 0})`));
      for (const a of m.actions ?? []) {
        const flags = [a.side_effects, a.idempotent ? "idempotent" : "not idempotent", riskColor(a.risk), a.requires_approval ? c.yellow("approval") : ""].filter(Boolean).join(c.dim(" · "));
        out(g, `  ${c.cyan(a.id)}  ${a.name}  ${c.dim("·")} ${flags}`);
        out(g, `    ${c.dim(a.description)}`);
        const props = Object.keys(((a.input_schema as Record<string, unknown>).properties as object) ?? {});
        out(g, `    ${c.dim("input:")} ${props.join(", ") || c.dim("(none)")}   ${c.dim("permissions:")} ${a.permissions.join(", ") || c.dim("none")}`);
      }
      if (m.steps) {
        out(g, c.bold("Workflow steps"));
        out(g, table(m.steps.map((s, i) => [String(i + 1), s.id, c.dim(s.uses), s.when ? c.dim(`when ${s.when}`) : ""])));
      }
      if (p.validation.warnings.length) {
        out(g);
        out(g, `${sym.warn} ${p.validation.warnings.length} warning(s); run ${c.bold("tapaworker validate")} for details`);
      }
    });

  program
    .command("docs")
    .description("Generate Markdown documentation from the manifest")
    .option("-o, --output <file>", "where to write it", "docs/ACTIONS.md")
    .option("--stdout", "print instead of writing a file")
    .action((o: { output: string; stdout?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const p = requireValidProject(g.project);
      const md = generateDocs(p.resolved);
      if (o.stdout) {
        process.stdout.write(md);
        return;
      }
      const target = resolve(p.dir, o.output);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, md);
      if (g.json) return printJson({ ok: true, file: target });
      resultLine(g, true, `Wrote ${c.cyan(relative(process.cwd(), target) || target)}`, `${(p.resolved.actions ?? []).length} actions documented`);
    });

}

function riskColor(risk: string): string {
  return risk === "high" ? c.red(risk) : risk === "medium" ? c.yellow(risk) : c.green(risk);
}
