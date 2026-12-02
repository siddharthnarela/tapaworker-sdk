/**
 * `tapaworker dev`: watch the project, re-validate and rebuild on change, and invoke actions from an interactive
 * prompt or the local web playground (http://localhost:4799). Works for both languages through the runner.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { join, relative, sep } from "node:path";
import type { Command } from "commander";
import type { ResolvedManifest, ManifestIssue } from "@tapaworker/manifest";
import { callRunner, loadLocalSettings, type RunnerResult, type RunnerTarget } from "@tapaworker/testing";
import { PLAYGROUND_HTML } from "../lib/playground.js";
import { locateProject, openProject } from "../lib/project.js";
import { prepareTarget } from "../lib/runtime.js";
import { CliError, c, duration, out, renderIssues, sym, table, type GlobalOptions } from "../lib/ui.js";

interface DevState {
  projectDir: string;
  manifest: ResolvedManifest | undefined;
  errors: ManifestIssue[];
  warnings: ManifestIssue[];
  buildError: string | undefined;
  target: RunnerTarget | undefined;
  manifestText: string;
}

interface InvokeBody {
  action: string;
  input: unknown;
  config?: Record<string, unknown>;
  secrets?: Record<string, string>;
  permissions?: string[];
  context?: Record<string, unknown>;
  deadlineSeconds?: number;
}

const MOCKS_FILE = "tapaworker.mocks.json";
const PLATFORM_PERMISSIONS = /^(knowledge|crm|email|calendar)\./;

/** What tapaworker.mocks.json provides (the runner turns it into fake platform services when env is local). */
export function describeMocks(projectDir: string): { present: boolean; sections: string[]; error?: string } {
  const file = join(projectDir, MOCKS_FILE);
  if (!existsSync(file)) return { present: false, sections: [] };
  try {
    const m = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const n = (v: unknown) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0);
    const sections: string[] = [];
    if (m.knowledge) sections.push(`knowledge ${n(m.knowledge)} docs`);
    if (m.crm) sections.push(`crm ${n((m.crm as { contacts?: unknown }).contacts)} contacts`);
    if (m.calendar) sections.push(`calendar ${n((m.calendar as { slots?: unknown }).slots)} slots`);
    if (m.email) sections.push("email");
    if (m.resources) sections.push(`resources ${n(m.resources)}`);
    return { present: true, sections };
  } catch (err) {
    return { present: true, sections: [], error: (err as Error).message };
  }
}

const IGNORED = /(^|[\\/])(\.tapaworker|node_modules|dist|\.venv|venv|__pycache__|\.pytest_cache|\.git|\.mypy_cache)([\\/]|$)|\.(pyc|swp|tmp)$|~$/;

async function loadState(projectDir: string): Promise<DevState> {
  const p = openProject(projectDir);
  const state: DevState = {
    projectDir: p.dir,
    manifest: p.resolved,
    errors: p.validation.errors,
    warnings: p.validation.warnings,
    buildError: undefined,
    target: undefined,
    manifestText: p.manifestText,
  };
  if (p.resolved) {
    try {
      state.target = await prepareTarget(p.dir, p.resolved, "dev");
    } catch (err) {
      state.buildError = (err as Error).message;
    }
  }
  return state;
}

function publicState(s: DevState) {
  const settings = s.manifest ? loadLocalSettings(s.projectDir, s.manifest.configuration) : { config: {}, secrets: {}, sources: {}, missing: [] };
  return {
    projectDir: s.projectDir,
    manifest: s.manifest ?? null,
    errors: s.errors,
    warnings: s.warnings,
    buildError: s.buildError ?? null,
    language: s.manifest?.runtime?.language ?? null,
    // Secret values never leave the CLI: the page only learns which keys are set.
    settings: { config: settings.config, secretKeys: Object.keys(settings.secrets), sources: settings.sources, missing: settings.missing },
    mocks: describeMocks(s.projectDir),
  };
}

export async function invokeDev(s: DevState, body: InvokeBody): Promise<{ response?: Record<string, unknown>; stderr: string; durationMs: number; protocolError?: string; error?: string }> {
  if (!s.manifest) return { error: "The manifest is invalid; fix it first.", stderr: "", durationMs: 0 };
  if (!s.target) return { error: s.buildError ?? "The resource is not built.", stderr: "", durationMs: 0 };
  const local = loadLocalSettings(s.projectDir, s.manifest.configuration);
  const ctx = body.context ?? {};
  const str = (v: unknown, d: string) => (typeof v === "string" && v !== "" ? v : d);
  const request = {
    protocol: "tapaworker.invoke/1",
    invocation_id: `inv_dev_${randomUUID().slice(0, 8)}`,
    resource: { id: s.manifest.id, version: s.manifest.version },
    action: body.action,
    input: body.input,
    context: {
      workspace_id: str(ctx.workspace_id, "ws_local"),
      department_id: typeof ctx.department_id === "string" && ctx.department_id ? ctx.department_id : null,
      worker_id: str(ctx.worker_id, "wkr_local"),
      unit_id: null,
      task_id: null,
      call_id: null,
      objective_id: null,
      permissions: Array.isArray(body.permissions) ? body.permissions.filter((p) => typeof p === "string") : [...s.manifest.permissions],
      locale: str(ctx.locale, "en-IN"),
      timezone: str(ctx.timezone, "Asia/Kolkata"),
      deadline_ms: Date.now() + Math.max(1, Math.min(600, Number(body.deadlineSeconds) || 60)) * 1000,
      trace_id: `tr_dev_${randomUUID().slice(0, 8)}`,
      env: "local",
    },
    config: { ...local.config, ...(body.config ?? {}) },
    secrets: { ...local.secrets, ...(body.secrets ?? {}) },
  };
  const r: RunnerResult = await callRunner(s.target, request);
  return {
    ...(r.response ? { response: r.response } : {}),
    stderr: redact(r.stderr, Object.values(request.secrets)),
    durationMs: r.durationMs,
    ...(r.protocolError ? { protocolError: r.protocolError } : {}),
  };
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const v of secrets) if (typeof v === "string" && v.length >= 4) out = out.split(v).join("[REDACTED]");
  return out;
}

function printResult(g: GlobalOptions, action: string, r: Awaited<ReturnType<typeof invokeDev>>): void {
  if (r.error) return out(g, `${sym.fail} ${r.error}`);
  const res = r.response as { status?: string; output?: unknown; error?: { code: string; message: string; details?: unknown; retryable?: boolean }; logs?: Array<{ level: string; message: string; fields?: unknown }>; metrics?: { duration_ms: number }; usage?: unknown } | undefined;
  if (!res) return out(g, `${sym.fail} ${r.protocolError ?? "no response"}\n${c.dim(r.stderr.trim())}`);
  for (const l of res.logs ?? []) {
    const color = l.level === "error" ? c.red : l.level === "warn" ? c.yellow : c.dim;
    out(g, `  ${color(l.level.padEnd(5))} ${l.message}${l.fields ? c.dim(" " + JSON.stringify(l.fields)) : ""}`);
  }
  const timing = c.dim(`${duration(res.metrics?.duration_ms ?? 0)} in action, ${duration(r.durationMs)} total${res.usage ? `, usage ${JSON.stringify(res.usage)}` : ""}`);
  if (res.status === "ok") {
    out(g, `${sym.ok} ${c.bold(action)} ${timing}`);
    out(g, JSON.stringify(res.output, null, 2));
  } else {
    out(g, `${sym.fail} ${c.bold(action)} ${c.red(res.error?.code ?? "error")}: ${res.error?.message ?? ""} ${timing}`);
    if (res.error?.details) out(g, c.dim(JSON.stringify(res.error.details, null, 2)));
  }
}

function readBody(req: IncomingMessage, limit = 5 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {
    /* no browser available */
  }
}

export function registerDev(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  program
    .command("dev")
    .description("Local development: watch, re-validate, and invoke actions from a prompt or the web playground")
    .option("-p, --port <port>", "playground port", "4799")
    .option("--host <host>", "interface to bind (keep it local: secrets from .env are used)", "127.0.0.1")
    .option("--no-playground", "do not start the web playground")
    .option("--no-prompt", "do not start the interactive prompt")
    .option("--open", "open the playground in a browser")
    .addHelpText(
      "after",
      `
Config comes from config.yaml and secrets from .env (then environment variables), as on the platform.
Platform capabilities (ctx.knowledge, ctx.crm, ctx.email, ctx.calendar, ctx.resources) use fakes built from
${MOCKS_FILE}: knowledge docs, crm contacts, calendar slots, resource outputs, email safe mode and limits.
Nothing is sent anywhere; what the fakes did is printed after each call.
The playground never receives secret values. Prompt commands: <action> [json], list, reload, open, help, quit.
`,
    )
    .action(async (o: { port: string; host: string; playground: boolean; prompt: boolean; open?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const dir = locateProject(g.project);
      let state = await loadState(dir);
      const clients = new Set<ServerResponse>();
      const port = Number(o.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CliError(`Invalid port ${o.port}`);

      const report = (s: DevState) => {
        const m = s.manifest;
        if (s.errors.length) {
          out(g, `${sym.fail} ${c.red("tapaworker.resource.yaml is invalid")}`);
          out(g, renderIssues(s.errors, s.manifestText));
        } else if (s.buildError) out(g, `${sym.fail} ${c.red(s.buildError)}`);
        else if (m) {
          out(g, `${sym.ok} ${c.bold(`${m.id}@${m.version}`)} ready ${c.dim(`(${m.runtime?.language ?? "content-only"}, ${(m.actions ?? []).length} actions${s.warnings.length ? `, ${s.warnings.length} warnings` : ""})`)}`);
          const mocks = describeMocks(s.projectDir);
          const usesPlatform = m.permissions.some((p) => PLATFORM_PERMISSIONS.test(p)) || (m.dependencies?.resources ?? []).length > 0;
          if (mocks.error) out(g, `${sym.warn} ${c.yellow(`${MOCKS_FILE} is not valid JSON (${mocks.error}); platform fakes are off`)}`);
          else if (mocks.present) out(g, c.dim(`  platform fakes from ${MOCKS_FILE}: ${mocks.sections.join(", ") || "empty"}`));
          else if (usesPlatform) out(g, `${sym.warn} ${c.yellow(`This resource uses platform capabilities; add ${MOCKS_FILE} to fake them locally (see docs/testing.md)`)}`);
        }
      };

      let reloading: Promise<void> | undefined;
      let pending = false;
      const reload = async (why?: string) => {
        if (reloading) {
          pending = true;
          return reloading;
        }
        reloading = (async () => {
          const started = Date.now();
          try {
            state = await loadState(dir);
          } catch (err) {
            state = { ...state, errors: [{ severity: "error", code: "load", message: (err as Error).message, path: "", file: "tapaworker.resource.yaml" }] };
          }
          if (why) out(g, c.dim(`\n↻ ${why} (${duration(Date.now() - started)})`));
          report(state);
          const payload = `event: state\ndata: ${JSON.stringify(publicState(state))}\n\n`;
          for (const client of clients) client.write(payload);
        })();
        await reloading;
        reloading = undefined;
        if (pending) {
          pending = false;
          await reload("changes during reload");
        }
      };

      // Watcher (recursive fs.watch works on macOS, Windows and Linux with Node 20+).
      let timer: NodeJS.Timeout | undefined;
      const changed = new Set<string>();
      let watcher: FSWatcher | undefined;
      try {
        watcher = watch(dir, { recursive: true }, (_event, file) => {
          const name = file ? String(file) : "";
          if (!name || IGNORED.test(name)) return;
          changed.add(name.split(sep).join("/"));
          clearTimeout(timer);
          timer = setTimeout(() => {
            const files = [...changed].slice(0, 3).join(", ") + (changed.size > 3 ? ", ..." : "");
            changed.clear();
            void reload(`changed: ${files}`);
          }, 150);
        });
      } catch (err) {
        out(g, `${sym.warn} File watching is unavailable (${(err as Error).message}); use "reload" in the prompt.`);
      }

      // Web playground (localhost only, with Host/Origin checks against DNS rebinding and CSRF).
      let url = "";
      if (o.playground) {
        const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `${o.host}:${port}`]);
        const server = createServer(async (req, res) => {
          const send = (status: number, body: string, type = "application/json") => {
            res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
            res.end(body);
          };
          if (!allowedHosts.has(req.headers.host ?? "")) return send(403, JSON.stringify({ error: "forbidden host" }));
          const origin = req.headers.origin;
          if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) return send(403, JSON.stringify({ error: "forbidden origin" }));
          const path = (req.url ?? "/").split("?")[0];
          try {
            if (req.method === "GET" && path === "/") {
              res.setHeader("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:");
              return send(200, PLAYGROUND_HTML, "text/html");
            }
            if (req.method === "GET" && path === "/api/state") return send(200, JSON.stringify(publicState(state)));
            if (req.method === "GET" && path === "/api/events") {
              res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
              res.write(`event: state\ndata: ${JSON.stringify(publicState(state))}\n\n`);
              clients.add(res);
              req.on("close", () => clients.delete(res));
              return;
            }
            if (req.method === "POST" && path === "/api/invoke") {
              if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, JSON.stringify({ error: "expected application/json" }));
              const body = JSON.parse(await readBody(req)) as InvokeBody;
              if (typeof body.action !== "string") return send(400, JSON.stringify({ error: "action is required" }));
              const result = await invokeDev(state, body);
              out(g, c.dim(`playground › ${body.action}: ${(result.response as { status?: string } | undefined)?.status ?? "failed"} (${duration(result.durationMs)})`));
              return send(200, JSON.stringify(result));
            }
            send(404, JSON.stringify({ error: "not found" }));
          } catch (err) {
            send(400, JSON.stringify({ error: (err as Error).message }));
          }
        });
        await new Promise<void>((resolve, reject) => {
          server.once("error", (err: NodeJS.ErrnoException) =>
            reject(err.code === "EADDRINUSE" ? new CliError(`Port ${port} is in use`, { hint: "Pass --port <port>, or stop the other process." }) : err),
          );
          server.listen(port, o.host, () => resolve());
        });
        url = `http://${o.host === "127.0.0.1" || o.host === "::1" ? "localhost" : o.host}:${port}`;
        if (o.host !== "127.0.0.1" && o.host !== "localhost" && o.host !== "::1") {
          out(g, `${sym.warn} ${c.yellow(`Listening on ${o.host}: anyone who can reach it can invoke your resource with your .env secrets.`)}`);
        }
      }

      out(g, `${c.bold(c.cyan("tapaworker"))} ${c.bold("dev")} ${c.dim(relative(process.cwd(), dir) || ".")}`);
      report(state);
      if (state.manifest?.actions?.length) out(g, table(state.manifest.actions.map((a) => [c.cyan(a.id), c.dim(a.name)])));
      if (url) out(g, `\n  Playground: ${c.bold(c.cyan(url))}`);
      out(g, c.dim("  Watching for changes. Type an action name to invoke it, or help."));
      if (url && o.open) openBrowser(url);

      if (o.prompt && process.stdin.isTTY) {
        const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: c.cyan("tapaworker› ") });
        rl.prompt();
        rl.on("line", async (line) => {
          const trimmed = line.trim();
          const [word, ...rest] = trimmed.split(/\s+/);
          const arg = trimmed.slice((word ?? "").length).trim();
          try {
            if (!word) {
              /* empty line */
            } else if (word === "quit" || word === "exit") {
              rl.close();
              return;
            } else if (word === "help") {
              out(g, "  <action> [json]   invoke an action (default input: its first example, or {})");
              out(g, "  list              list actions        reload   re-validate and rebuild");
              out(g, "  open              open the playground  quit     stop");
            } else if (word === "list") {
              out(g, table((state.manifest?.actions ?? []).map((a) => [c.cyan(a.id), a.side_effects, c.dim(a.description)])));
            } else if (word === "reload") {
              await reload("manual reload");
            } else if (word === "open") {
              if (url) openBrowser(url);
            } else {
              const action = word === "invoke" ? rest[0] ?? "" : word;
              const jsonText = word === "invoke" ? arg.slice(action.length).trim() : arg;
              const a = state.manifest?.actions?.find((x) => x.id === action);
              if (!a) out(g, `${sym.warn} Unknown action "${action}". Type list.`);
              else {
                const input = jsonText ? JSON.parse(jsonText) : (a.examples?.[0]?.input ?? {});
                printResult(g, action, await invokeDev(state, { action, input }));
              }
            }
          } catch (err) {
            out(g, `${sym.fail} ${(err as Error).message}`);
          }
          rl.prompt();
        });
        rl.on("close", () => {
          watcher?.close();
          process.exit(0);
        });
      }
      // Keep running until Ctrl+C.
      process.on("SIGINT", () => {
        watcher?.close();
        process.exit(0);
      });
    });
}
