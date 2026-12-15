/** `tapaworker create`: scaffold a resource project from templates/<language>/<template>. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Command } from "commander";
import { cancel, confirm, intro, isCancel, note as boxNote, outro, select, text } from "@clack/prompts";
import { validateManifestFile } from "@tapaworker/manifest";
import { cliVersion, localPythonSdk, templatesDir } from "../lib/paths.js";
import { CliError, EXIT, c, gap, header, interactive, nextSteps, out, printJson, renderIssues, result as resultLine, steps, type GlobalOptions, type NextStep, type Steps } from "../lib/ui.js";

export type ResourceType = "tool" | "integration" | "skill" | "workflow" | "data_connector" | "knowledge_processor";
export type TemplateLanguage = "typescript" | "python";

export interface TemplateInfo {
  id: string;
  type: ResourceType;
  title: string;
  description: string;
}

export const TEMPLATES: TemplateInfo[] = [
  { id: "basic-tool", type: "tool", title: "Basic tool", description: "A pure-computation tool (no network): the simplest starting point" },
  { id: "http-api-tool", type: "tool", title: "HTTP API tool", description: "Calls one public JSON API through ctx.fetch with an allowlist" },
  { id: "web-research-tool", type: "tool", title: "Web research tool", description: "Searches and fetches web pages, returns cleaned text and sources" },
  { id: "api-integration", type: "integration", title: "API integration", description: "A third-party REST service with an API key (read and write actions)" },
  { id: "oauth-integration", type: "integration", title: "OAuth integration", description: "A service that uses OAuth 2.0; the platform injects the access token" },
  { id: "ai-skill", type: "skill", title: "AI skill", description: "Instructions (SKILL.md) for Workers plus a knowledge-backed action" },
  { id: "workflow", type: "workflow", title: "Workflow", description: "Steps over local actions and other resources, with templates and conditions" },
  { id: "data-connector", type: "data_connector", title: "Data connector", description: "list / get / search / sync over a paginated REST data source" },
  { id: "database-connector", type: "data_connector", title: "Database connector", description: "Read-only, parameterised SQL queries through a SQL-over-HTTPS gateway" },
  { id: "knowledge-processor", type: "knowledge_processor", title: "Knowledge processor", description: "Turns documents into chunks, facts and metadata for the knowledge base" },
];

const DEFAULT_FOR_TYPE: Record<ResourceType, string> = {
  tool: "basic-tool",
  integration: "api-integration",
  skill: "ai-skill",
  workflow: "workflow",
  data_connector: "data-connector",
  knowledge_processor: "knowledge-processor",
};

/** What each type is for, in the words a newcomer would use (the guided create shows these). */
const TYPE_INFO: Record<ResourceType, { label: string; hint: string }> = {
  tool: { label: "Tool", hint: "does one job for a Worker: calculate, look something up, call an API" },
  integration: { label: "Integration", hint: "connects Workers to a third-party service (API key or OAuth)" },
  skill: { label: "Skill", hint: "instructions and know-how that Workers follow" },
  workflow: { label: "Workflow", hint: "steps that combine actions, with conditions" },
  data_connector: { label: "Data connector", hint: "lists, searches and syncs records from a data source" },
  knowledge_processor: { label: "Knowledge processor", hint: "turns documents into chunks and facts for the knowledge base" },
};

const SKIP = new Set(["node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", "dist", ".tapaworker", ".DS_Store"]);
const PLACEHOLDERS = ["resource_id", "resource_name", "author_name"] as const;

export function slugify(name: string): string {
  let s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  if (!/^[a-z]/.test(s)) s = `r-${s}`;
  while (s.length < 3) s += "x";
  return s;
}

export function validateId(id: string): string | undefined {
  return /^[a-z][a-z0-9-]{2,62}$/.test(id) ? undefined : "3-63 characters: lowercase letters, digits and hyphens, starting with a letter";
}

function gitAuthor(): string {
  const r = spawnSync("git", ["config", "--get", "user.name"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : "Your Name";
}

export function templatePath(language: TemplateLanguage, template: string): string {
  return join(templatesDir(), language, template);
}

/** Per-language descriptions from templates/<language>/templates.json (the language's own index). */
export function templateIndex(language: TemplateLanguage): Record<string, string> {
  try {
    const idx = JSON.parse(readFileSync(join(templatesDir(), language, "templates.json"), "utf8")) as { templates?: Array<{ name: string; description: string }> };
    return Object.fromEntries((idx.templates ?? []).map((t) => [t.name, t.description]));
  } catch {
    return {};
  }
}

export function availableTemplates(language: TemplateLanguage): TemplateInfo[] {
  return TEMPLATES.filter((t) => existsSync(templatePath(language, t.id)));
}

/** Copy a template, replacing {{resource_id}}, {{resource_name}} and {{author_name}} (and only those). */
export function renderTemplate(src: string, dest: string, values: Record<(typeof PLACEHOLDERS)[number], string>): string[] {
  const written: string[] = [];
  const yamlSafe = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (SKIP.has(name) || name.endsWith(".pyc")) continue;
      const from = join(dir, name);
      const relPath = relative(src, from);
      const outName = name === "_gitignore" ? ".gitignore" : name;
      const to = join(dest, relative(src, dir), outName);
      if (statSync(from).isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(from);
        continue;
      }
      const buf = readFileSync(from);
      let content: Buffer | string = buf;
      if (!buf.includes(0)) {
        let t = buf.toString("utf8");
        for (const key of PLACEHOLDERS) {
          // Values land inside quoted YAML/JSON strings in the templates; escape quotes for safety.
          t = t.split(`{{${key}}}`).join(/\.(ya?ml|json)$/.test(name) ? yamlSafe(values[key]) : values[key]);
        }
        content = t;
      }
      mkdirSync(join(dest, relative(src, dir)), { recursive: true });
      writeFileSync(to, content);
      written.push(relPath === name ? outName : join(relative(src, dir), outName));
    }
  };
  walk(src);
  return written;
}

function installPython(dir: string, s: Steps): void {
  const python = process.env.TAPAWORKER_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
  const step = (args: string[], what: string, cmd = python) => {
    s.step(what);
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) {
      const lines = (r.stderr || r.stdout || r.error?.message || "").trim().split("\n").filter((l) => l.trim() && !l.startsWith("[notice]"));
      const noSdk = lines.some((l) => /No matching distribution found for tapaworker-/.test(l));
      throw new CliError(`${what} failed: ${lines.slice(-3).join(" ")}`, {
        ...(noSdk ? { hint: "pip could not find the TapAworker Python packages. See https://developers.tapaworker.in/docs/quickstart#python-packages" } : {}),
      });
    }
  };
  step(["-m", "venv", ".venv"], "Creating .venv");
  const venvPython = process.platform === "win32" ? join(dir, ".venv", "Scripts", "python.exe") : join(dir, ".venv", "bin", "python");
  const sdk = localPythonSdk();
  if (sdk) {
    const testingPkg = join(sdk, "..", "python-testing");
    step(["-m", "pip", "install", "--quiet", "-e", sdk, ...(existsSync(testingPkg) ? ["-e", testingPkg] : [])], "Installing the local tapaworker SDK", venvPython);
  }
  const reqs = existsSync(join(dir, "requirements.txt")) ? ["-r", "requirements.txt"] : [];
  step(["-m", "pip", "install", "--quiet", ...reqs, "pytest>=8", ...(sdk ? [] : ["tapaworker-testing"])], "Installing dependencies and pytest", venvPython);
}

/** `npm install` in a new TypeScript project (quiet; npm's own error is shown when it fails). */
function installNode(dir: string, s: Steps): void {
  s.step("Installing dependencies (npm install)");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const r = spawnSync(npm, ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, encoding: "utf8", windowsHide: true, shell: process.platform === "win32" });
  if (r.status !== 0) {
    const lines = (r.stderr || r.stdout || r.error?.message || "").trim().split("\n").filter((l) => l.trim());
    throw new CliError(`npm install failed: ${lines.slice(-3).join(" ")}`, { hint: "The project was created. Fix the problem above, then run npm install in it." });
  }
}

interface CreateFlags {
  language?: string;
  type?: string;
  template?: string;
  name?: string;
  id?: string;
  dir?: string;
  author?: string;
  force?: boolean;
  install?: boolean;
  list?: boolean;
}

export function registerCreate(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  program
    .command("create")
    .description("Create a new resource project from a template")
    .argument("[dir]", "directory to create (default: the resource id)")
    .option("-l, --language <language>", "typescript or python")
    .option("-t, --type <type>", "tool, integration, skill, workflow, data_connector or knowledge_processor")
    .option("--template <template>", "template id (see --list)")
    .option("-n, --name <name>", "human-readable name, e.g. \"Weather forecast\"")
    .option("--id <id>", "resource id (kebab-case; default: from the name)")
    .option("-d, --dir <dir>", "directory to create (same as the [dir] argument)")
    .option("--author <name>", "author name (default: git user.name)")
    .option("--install", "install dependencies now (TypeScript: npm install; Python: .venv with the SDK, dependencies and pytest)")
    .option("-f, --force", "write into a non-empty directory")
    .option("--list", "list templates")
    .addHelpText(
      "after",
      `
Examples:
  $ tapaworker create                                   # guided: asks what you are building
  $ tapaworker create --name "Weather forecast" --template http-api-tool
  $ tapaworker create --language python --type integration --name "CRM sync" --dir crm-sync
  $ tapaworker create --list
`,
    )
    .action(async (dirArg: string | undefined, f: CreateFlags, cmd: Command) => {
      const g = globals(cmd);
      if (f.list) {
        const descriptions = { typescript: templateIndex("typescript"), python: templateIndex("python") };
        const lang = f.language === "python" ? "python" : "typescript";
        const rows = TEMPLATES.map((t) => ({
          ...t,
          description: descriptions[lang][t.id] ?? t.description,
          languages: (["typescript", "python"] as const).filter((l) => existsSync(templatePath(l, t.id))),
        }));
        if (g.json) return printJson(rows);
        for (const t of rows) out(g, `  ${c.cyan(t.id.padEnd(20))} ${t.type.padEnd(20)} ${t.description} ${c.dim(`[${t.languages.join(", ")}]`)}`);
        return;
      }
      const ask = interactive(g) && !(f.name || f.id);
      if (ask) intro(`${c.cyan("◆")} ${c.bold("tapaworker")} ${c.dim(cliVersion())}  ${c.bold("create")}  ${c.dim("a new resource project")}`);
      const bail = <T>(v: T): Exclude<T, symbol> => {
        if (isCancel(v)) {
          cancel("Cancelled; nothing was created.");
          process.exit(EXIT.FAILURE);
        }
        return v as Exclude<T, symbol>;
      };

      let language = f.language as TemplateLanguage | undefined;
      if (language && language !== "typescript" && language !== "python") {
        throw new CliError(`Unknown language "${language}"`, { hint: "Use --language typescript or --language python." });
      }
      if (f.type && !DEFAULT_FOR_TYPE[f.type as ResourceType]) {
        throw new CliError(`Unknown type "${f.type}"`, { hint: `Use one of: ${Object.keys(DEFAULT_FOR_TYPE).join(", ")}` });
      }

      // What are you building? (type, then template), then the language that template exists in.
      let type = f.type as ResourceType | undefined;
      let template = f.template;
      if (ask && !template && !type) {
        type = bail(
          await select({
            message: "What are you building?",
            options: (Object.keys(TYPE_INFO) as ResourceType[]).map((t) => ({ value: t, label: TYPE_INFO[t].label, hint: TYPE_INFO[t].hint })),
            initialValue: "tool" as ResourceType,
          }),
        );
      }
      if (ask && !template) {
        const forType = TEMPLATES.filter((t) => (!type || t.type === type) && (!language || existsSync(templatePath(language, t.id))));
        if (forType.length > 1) {
          template = bail(
            await select({
              message: "Start from",
              options: forType.map((t) => ({ value: t.id, label: t.title, hint: t.description })),
              initialValue: type ? DEFAULT_FOR_TYPE[type] : "basic-tool",
            }),
          );
        } else if (forType.length === 1) template = forType[0]!.id;
      }
      template ??= type ? DEFAULT_FOR_TYPE[type] : "basic-tool";
      const info = TEMPLATES.find((t) => t.id === template);
      if (!info) throw new CliError(`Unknown template "${template}"`, { hint: `Templates: ${TEMPLATES.map((t) => t.id).join(", ")}` });
      if (f.type && info.type !== f.type) throw new CliError(`Template ${template} creates a ${info.type}, not a ${f.type}`);
      if (!language && ask) {
        const langs = (["typescript", "python"] as const).filter((l) => existsSync(templatePath(l, info.id)));
        language =
          langs.length > 1
            ? bail(await select({ message: "Language", options: [{ value: "typescript" as TemplateLanguage, label: "TypeScript", hint: "Node 20+" }, { value: "python" as TemplateLanguage, label: "Python", hint: "3.11+" }] }))
            : langs[0];
      }
      language ??= "typescript";
      const src = templatePath(language, template);
      if (!existsSync(src)) {
        throw new CliError(`There is no ${language} ${template} template yet`, {
          hint: `Available for ${language}: ${availableTemplates(language).map((t) => t.id).join(", ") || "none"}`,
        });
      }

      // Name and id
      let name = f.name;
      if (!name && ask) {
        name = bail(await text({ message: "Name", placeholder: "Weather forecast", validate: (v) => (v && v.trim().length > 0 ? undefined : "A name is required") })).trim();
      }
      if (!name && !f.id) throw new CliError("A name or id is required", { hint: 'Pass --name "My resource" (or run it in a terminal to be asked).' });
      let id = f.id ?? slugify(name ?? "");
      if (!f.id && ask) {
        id = bail(await text({ message: "Id (used in the registry; it cannot change later)", initialValue: id, validate: (v) => validateId(v ?? "") }));
      }
      const idProblem = validateId(id);
      if (idProblem) throw new CliError(`Invalid id "${id}": ${idProblem}`);
      name ??= id;

      // Directory
      let dir = f.dir ?? dirArg;
      if (!dir && ask) dir = bail(await text({ message: "Folder", initialValue: `./${id}` }));
      const target = resolve(dir ?? id);
      if (existsSync(target) && readdirSync(target).length > 0 && !f.force) {
        if (ask) {
          const ok = bail(await confirm({ message: `${relative(process.cwd(), target) || target} is not empty. Write into it anyway?`, initialValue: false }));
          if (!ok) {
            cancel("Cancelled; nothing was created.");
            process.exit(EXIT.FAILURE);
          }
        } else throw new CliError(`${target} exists and is not empty`, { hint: "Choose another --dir, or pass --force." });
      }
      if (existsSync(join(target, "tapaworker.resource.yaml")) && !f.force) {
        throw new CliError(`${target} already contains a resource`, { hint: "Pass --force to overwrite it." });
      }

      // Install now?
      let install = f.install ?? false;
      if (ask && f.install === undefined) {
        install = bail(
          await confirm({
            message: language === "python" ? "Create .venv and install the SDK and pytest now?" : "Install dependencies now (npm install)?",
            initialValue: true,
          }),
        );
      }

      const relDir = relative(process.cwd(), target) || ".";
      if (ask) boxNote([`${c.dim("type")}      ${TYPE_INFO[info.type].label} · ${info.title}`, `${c.dim("language")}  ${language === "python" ? "Python" : "TypeScript"}`, `${c.dim("id")}        ${id}`, `${c.dim("folder")}    ${relDir}`].join("\n"), name);
      else if (!g.json) header(g, "create", `${id} · ${language} ${template}`);

      const author = f.author ?? gitAuthor();
      const s = steps(g);
      let files: string[];
      try {
        s.step(`Copying the ${info.title.toLowerCase()} template`);
        mkdirSync(target, { recursive: true });
        files = renderTemplate(src, target, { resource_id: id, resource_name: name, author_name: author });
        s.done(`Copied the ${info.title.toLowerCase()} template ${c.dim(`(${files.length} files)`)}`);

        // The result must be valid out of the box.
        s.step("Checking tapaworker.resource.yaml");
        const check = validateManifestFile(join(target, "tapaworker.resource.yaml"), { project: true });
        if (!check.valid) {
          s.fail();
          if (!g.json) out(g, renderIssues(check.errors, check.source?.text));
          throw new CliError(`The ${template} template produced an invalid manifest`, { hint: "This is a bug in the template; please report it." });
        }
        s.done("Manifest is valid");

        if (install) {
          if (language === "python") installPython(target, s);
          else installNode(target, s);
          s.done();
        }
      } catch (err) {
        s.fail();
        throw err;
      } finally {
        s.stop();
      }

      if (g.json) {
        return printJson({ ok: true, dir: target, id, name, language, template, type: info.type, files: files.sort() });
      }
      const next: NextStep[] = [
        ...(relDir !== "." ? ([[`cd ${relDir}`]] as NextStep[]) : []),
        ...(language === "python" && !install ? ([[`python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"`, "SDK + pytest"]] as NextStep[]) : []),
        ...(language === "typescript" && !install ? ([["npm install", "SDK, types and test helpers"]] as NextStep[]) : []),
        ["tapaworker dev", "try it in the playground at http://localhost:4799"],
        ["tapaworker test", "the standard test report"],
      ];
      const summary = `Created ${c.bold(id)} ${c.dim(`(${language} ${template}, ${files.length} files)`)} in ${c.cyan(relDir)}`;
      if (ask) outro(summary);
      else {
        gap(g);
        resultLine(g, true, summary);
      }
      nextSteps(g, next);
    });
}
