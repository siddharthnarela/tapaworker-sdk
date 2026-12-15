/**
 * Registry commands (spec/registry-api.yaml): login/logout/whoami, publish/status, versions/info/search,
 * yank/deprecate and missing-resource requests. Tokens live in the OS keychain (lib/credentials.ts) and are
 * never printed; only a short fingerprint is shown. deploy/rollback/deployment-status are not developer
 * commands in this release and exit 2.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import type { Command } from "commander";
import { confirm, isCancel, password } from "@clack/prompts";
import { DEFAULT_PROFILE, STAGING_PROFILE, activeProfile, validateProfileName } from "../lib/config.js";
import { deleteToken, describeStore, fingerprint, readToken, storeToken, validateToken, type StoreKind } from "../lib/credentials.js";
import { checkArtifact, type ArtifactInfo } from "../lib/publish-checks.js";
import {
  RegistryApiError,
  RegistryClient,
  type ResourceRequest,
  type ResourceVersion,
  type Submission,
  type SubmissionState,
} from "../lib/registry-client.js";
import { locateProject } from "../lib/project.js";
import { CliError, EXIT, c, details, duration, header, interactive, nextSteps, note, out, printJson, result as resultLine, rich, steps, sym, table, type GlobalOptions } from "../lib/ui.js";

const TOKEN_PATTERN = /^twp_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{20,}$/;
const PENDING: SubmissionState[] = ["uploaded", "validating"];

export const NOT_A_DEVELOPER_COMMAND =
  "Deployment is not a developer command. Published resources reach workspaces through TapAworker (automatic picking or a staff install), and each workspace Owner approves the resource's permissions in the console.";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function notAvailable(command: string, opts: GlobalOptions): never {
  if (opts.json) {
    printJson({ ok: false, command, error: { code: "not_available", message: NOT_A_DEVELOPER_COMMAND } });
  } else {
    process.stderr.write(`${sym.warn} ${c.bold(`tapaworker ${command}`)}: ${NOT_A_DEVELOPER_COMMAND}\n`);
    process.stderr.write(`  ${c.dim("Nothing was sent anywhere. Use `tapaworker publish`, then `tapaworker status` to follow review.")}\n`);
  }
  process.exit(EXIT.UNAVAILABLE);
}

/** Turn an API error into a CLI error with a useful hint. */
export function apiError(err: unknown): never {
  if (!(err instanceof RegistryApiError)) throw err;
  const hints: Record<string, string> = {
    unauthorized: "Your token is missing, expired or revoked. Ask TapAworker staff for a new one and run `tapaworker login --token`.",
    forbidden: "Your token lacks the scope for this, your developer account is suspended, or you do not own this resource.",
    api_version_unsupported: "Upgrade the CLI: npm install -g @tapaworker/cli@latest",
    rate_limited: "Too many requests; wait a minute (uploads are limited to 20 a day).",
    version_exists: "Versions are immutable. Bump the version in tapaworker.resource.yaml and package again.",
    id_taken: "Another developer (or a built-in resource) owns this id. Choose a different id.",
  };
  throw new CliError(err.message, { hint: err.hint ?? hints[err.code], code: err.code });
}

interface ProfileOpt {
  profile?: string;
}

async function clientFor(o: ProfileOpt): Promise<{ client: RegistryClient; profile: string; baseUrl: string; store: StoreKind }> {
  const { name, profile } = activeProfile(o.profile);
  const stored = await readToken(name);
  if (!stored) {
    throw new CliError(`Not logged in (profile ${name})`, { hint: "Run `tapaworker login --token` with the token TapAworker staff gave you.", code: "unauthorized" });
  }
  return { client: new RegistryClient({ baseUrl: profile.base_url, token: stored.token }), profile: name, baseUrl: profile.base_url, store: stored.store };
}

function parseRef(ref: string): { id: string; version: string } {
  const m = /^([a-z][a-z0-9-]{2,62})@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(ref);
  if (!m) throw new CliError(`"${ref}" is not <id>@<version>`, { hint: "For example: weather-tool@1.2.0", exitCode: EXIT.USAGE, code: "usage" });
  return { id: m[1]!, version: m[2]! };
}

function parseId(id: string): string {
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(id)) throw new CliError(`"${id}" is not a resource id`, { hint: "Ids look like weather-tool.", exitCode: EXIT.USAGE, code: "usage" });
  return id;
}

const stateColour = (s: string): string =>
  s === "published" || s === "approved" ? c.green(s) : s === "validation_failed" || s === "yanked" ? c.red(s) : s === "in_review" || s === "validating" || s === "uploaded" ? c.cyan(s) : c.yellow(s);

function explainState(s: SubmissionState): string {
  const text: Record<SubmissionState, string> = {
    uploaded: "uploaded; validation will start shortly",
    validating: "the registry is re-running every check in its sandbox",
    validation_failed: "validation failed; fix the problems below and publish a new build",
    in_review: "validation passed; waiting for a TapAworker reviewer",
    changes_requested: "the reviewer asked for changes; see the notes, then publish a new version",
    approved: "approved; installable in TapAworker's own workspaces until it is published",
    published: "published; workspaces can install it",
    deprecated: "deprecated; existing installs keep working",
    yanked: "yanked; it no longer runs anywhere",
  };
  return text[s] ?? s;
}

function printSubmission(g: GlobalOptions, s: Submission): void {
  out(g, `${c.dim("submission")}  ${s.id}`);
  out(g, `${c.dim("resource")}    ${s.resource_id}@${s.version}`);
  out(g, `${c.dim("state")}       ${stateColour(s.state)} ${c.dim(`(${explainState(s.state)})`)}`);
  if (s.request_id) out(g, `${c.dim("request")}     ${s.request_id}`);
  if (s.error) out(g, `${c.dim("error")}       ${c.red(s.error.code)} ${s.error.message}`);
  // A registry that answers with a report in another shape must not fail a publish that already succeeded.
  const report = Array.isArray(s.report?.checks) ? s.report : undefined;
  const failed = report?.checks.filter((k) => k.status === "failed") ?? [];
  const warned = report?.checks.filter((k) => k.status === "warning") ?? [];
  if (report) {
    out(g, `${c.dim("report")}      ${report.result === "passed" ? c.green("passed") : c.red("failed")}${report.summary ? c.dim(` (${report.summary.passed ?? 0} passed, ${report.summary.failed ?? 0} failed, ${report.summary.warnings ?? 0} warnings)`) : ""}`);
    for (const k of failed) out(g, `  ${sym.fail} ${k.section ? `${k.section}: ` : ""}${k.name}${k.message ? c.dim(` — ${k.message}`) : ""}${k.code ? c.dim(` [${k.code}]`) : ""}`);
    for (const k of warned.slice(0, 10)) out(g, `  ${sym.warn} ${k.section ? `${k.section}: ` : ""}${k.name}${k.message ? c.dim(` — ${k.message}`) : ""}`);
  }
  if (s.review?.notes) out(g, `${c.dim("reviewer")}    ${s.review.decision}: ${s.review.notes}`);
}

function findArtifact(g: GlobalOptions, explicit?: string): string {
  if (explicit) {
    const p = resolve(explicit);
    if (!existsSync(p)) throw new CliError(`${explicit} does not exist`, { hint: "Build it with `tapaworker package`." });
    return p;
  }
  const dir = locateProject(g.project);
  const yaml = readFileSync(join(dir, "tapaworker.resource.yaml"), "utf8");
  const id = /^id:\s*["']?([a-z0-9-]+)["']?\s*$/m.exec(yaml)?.[1];
  const version = /^version:\s*["']?([0-9A-Za-z.+-]+)["']?\s*$/m.exec(yaml)?.[1];
  const dist = join(dir, "dist");
  const wanted = id && version ? join(dist, `${id}-${version}.tapaworker.tgz`) : undefined;
  if (wanted && existsSync(wanted)) return wanted;
  const any = existsSync(dist) ? readdirSync(dist).filter((f) => f.endsWith(".tapaworker.tgz")) : [];
  throw new CliError(wanted ? `${relative(process.cwd(), wanted)} not found` : "No artifact found", {
    hint: any.length ? `Found ${any.join(", ")}; pass the one to publish, or run \`tapaworker package\` for the current version.` : "Run `tapaworker package` first.",
  });
}

async function poll(client: RegistryClient, id: string, timeoutMs: number, onState: (s: Submission) => void): Promise<Submission> {
  const interval = Number(process.env.TAPAWORKER_POLL_INTERVAL_MS ?? 3000);
  const started = Date.now();
  let last = "";
  for (;;) {
    const s = await client.getSubmission(id).catch(apiError);
    if (s.state !== last) {
      last = s.state;
      onState(s);
    }
    if (!PENDING.includes(s.state)) return s;
    if (Date.now() - started > timeoutMs) return s;
    await new Promise((r) => setTimeout(r, interval));
  }
}

function withProfile(cmd: Command): Command {
  return cmd.option("--profile <name>", "profile to use (default: the active profile; `staging` is built in)");
}

export function registerRegistryCommands(program: Command, globals: (cmd: Command) => GlobalOptions): void {
  // ---- login / logout / whoami ----------------------------------------------------------------------------
  program
    .command("login")
    .description("Verify a registry token and store it in the OS keychain")
    .option("--token [token]", "the token; omit the value to be prompted, or pipe it on stdin")
    .option("--token-stdin", "read the token from stdin (for CI)")
    .option("--profile <name>", "profile to store the token for")
    .option("--no-verify", "store the token without checking it with the registry")
    .addHelpText(
      "after",
      `
TapAworker staff create developer tokens (twp_...) for you; each is shown once. The CLI checks the token with the
registry, then stores it in the OS keychain, or in an encrypted file (mode 600) under the config directory when no
keychain is available. Tokens are never printed.

Examples:
  $ tapaworker login --token                       # prompts without echoing
  $ echo "$TOKEN" | tapaworker login --token-stdin
  $ tapaworker login --token --profile staging     # the staging registry
`,
    )
    .action(async (o: { token?: string | boolean; tokenStdin?: boolean; profile?: string; verify?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const { name: profile, profile: p } = activeProfile(o.profile ? validateProfileName(o.profile) : undefined);
      let raw: string | undefined = typeof o.token === "string" ? o.token : undefined;
      if (raw === undefined && (o.tokenStdin || !process.stdin.isTTY)) raw = await readStdin();
      if (raw === undefined) {
        if (!interactive(g)) throw new CliError("No token given", { hint: "Pass --token <token> or pipe it: echo $TOKEN | tapaworker login --token-stdin" });
        const answer = await password({ message: "Paste your TapAworker developer token (input is hidden)", validate: (v) => (v && v.trim() ? undefined : "Token is required") });
        if (isCancel(answer)) throw new CliError("Cancelled", { exitCode: EXIT.FAILURE });
        raw = answer;
      }
      if (typeof o.token === "string" && !g.json) {
        process.stderr.write(c.dim("note: tokens passed as arguments can end up in shell history; prefer --token without a value or --token-stdin\n"));
      }
      const token = validateToken(raw);
      if (!TOKEN_PATTERN.test(token)) {
        throw new CliError("That does not look like a TapAworker developer token (they start with twp_)", { hint: "Paste the token exactly as TapAworker staff gave it to you." });
      }
      let identity: { email: string; name: string; scopes: string[]; expires_at: string; env: string } | null = null;
      if (o.verify !== false) {
        const client = new RegistryClient({ baseUrl: p.base_url, token });
        const who = await client.whoami().catch(apiError);
        identity = { email: who.developer.email, name: who.developer.name, scopes: who.token.scopes, expires_at: who.token.expires_at, env: who.env };
      }
      const store = await storeToken(profile, token);
      const fp = fingerprint(token);
      if (g.json) {
        printJson({ ok: true, profile, base_url: p.base_url, store, fingerprint: fp, verified: identity !== null, identity });
        return;
      }
      resultLine(g, identity ? true : "warn", identity ? `Logged in as ${c.bold(identity.email)}` : "Token stored (not verified)", `profile ${profile}`);
      details(g, [
        ["registry", p.base_url],
        ["stored in", `${describeStore(store)} ${c.dim(`(${fp})`)}`],
        ["scopes", identity?.scopes.join(", ")],
        ["expires", identity?.expires_at],
      ]);
      if (store === "encrypted-file") {
        out(g, c.dim("  No OS keychain was available, so an encrypted file was used. Set TAPAWORKER_CREDENTIALS_PASSPHRASE for stronger protection."));
      }
      nextSteps(g, [
        ...(identity ? [] : ([["tapaworker whoami", "check the token with the registry"]] as Array<[string, string]>)),
        ["tapaworker package && tapaworker publish --wait", "send a resource for review"],
      ]);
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

  withProfile(program.command("whoami").description("Show who your token belongs to, its scopes and expiry"))
    .option("--offline", "only show the stored token's fingerprint; do not contact the registry")
    .action(async (o: ProfileOpt & { offline?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const { name, profile } = activeProfile(o.profile);
      const stored = await readToken(name);
      const base = { profile: name, base_url: profile.base_url, token_stored: Boolean(stored), store: stored?.store ?? null, fingerprint: stored ? fingerprint(stored.token) : null };
      if (!stored || o.offline) {
        if (g.json) printJson({ ...base, identity: null });
        else {
          out(g, `${c.dim("profile")}   ${name}`);
          out(g, `${c.dim("registry")}  ${profile.base_url}`);
          out(g, `${c.dim("token")}     ${stored ? `stored in ${describeStore(stored.store)} ${c.dim(`(${fingerprint(stored.token)})`)}` : c.yellow("none (run `tapaworker login --token`)")}`);
        }
        process.exitCode = stored ? EXIT.OK : EXIT.FAILURE;
        return;
      }
      const who = await new RegistryClient({ baseUrl: profile.base_url, token: stored.token }).whoami().catch(apiError);
      if (g.json) return printJson({ ...base, identity: who });
      out(g, `${c.dim("developer")} ${who.developer.name} <${who.developer.email}> ${who.developer.status === "active" ? "" : c.red(who.developer.status)}`);
      out(g, `${c.dim("profile")}   ${name} ${c.dim(`(${who.env})`)}`);
      out(g, `${c.dim("registry")}  ${profile.base_url}`);
      out(g, `${c.dim("token")}     ${who.token.id} ${c.dim(`(${fingerprint(stored.token)}, ${describeStore(stored.store)})`)}`);
      out(g, `${c.dim("scopes")}    ${who.token.scopes.join(", ")}`);
      out(g, `${c.dim("expires")}   ${who.token.expires_at}`);
      if (who.limits.uploads_remaining_today !== undefined) out(g, `${c.dim("uploads")}   ${who.limits.uploads_remaining_today} left today`);
    });

  // ---- publish / status -------------------------------------------------------------------------------------
  withProfile(
    program
      .command("publish [artifact]")
      .description("Upload a packaged resource (.tapaworker.tgz) for validation and review")
      .option("--request <id>", "the missing-resource request this resource answers (req_...)")
      .option("--notes <text>", "notes for the reviewer: what changed, how to try it")
      .option("--wait", "wait until server-side validation finishes")
      .option("--timeout <minutes>", "with --wait: give up waiting after this many minutes", "15")
      .option("--skip-local-checks", "upload without running the local artifact checks first")
      .option("--channel <channel>", "staging or production: picks the staging or production registry (the `staging` or `default` profile) when --profile is not given"),
  )
    .addHelpText(
      "after",
      `
Without [artifact], publishes dist/<id>-<version>.tapaworker.tgz of the current project (build it with
\`tapaworker package\`). The registry re-runs every check in its sandbox, then a TapAworker reviewer approves it.
Versions are immutable: a new build needs a new version number.

Exit codes: 0 submitted (with --wait: validation passed), 1 local checks or validation failed.

Examples:
  $ tapaworker package && tapaworker publish --wait
  $ tapaworker publish dist/weather-tool-1.0.0.tapaworker.tgz --request req_7f2a --notes "Answers the weather request"
`,
    )
    .action(async (artifact: string | undefined, o: ProfileOpt & { request?: string; notes?: string; wait?: boolean; timeout: string; skipLocalChecks?: boolean; channel?: string }, cmd: Command) => {
      const g = globals(cmd);
      if (o.channel !== undefined) {
        if (!["staging", "production"].includes(o.channel)) throw new CliError(`Unknown channel "${o.channel}"`, { hint: "Use staging or production.", exitCode: EXIT.USAGE, code: "usage" });
        o.profile ??= o.channel === "staging" ? STAGING_PROFILE : DEFAULT_PROFILE;
      }
      if (o.request && !/^req_[A-Za-z0-9]{4,40}$/.test(o.request)) throw new CliError(`"${o.request}" is not a request id (req_...)`, { exitCode: EXIT.USAGE, code: "usage" });
      if (o.notes && o.notes.length > 4000) throw new CliError("--notes is longer than 4000 characters", { exitCode: EXIT.USAGE, code: "usage" });
      const timeoutMin = Number(o.timeout);
      if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) throw new CliError("--timeout must be a positive number of minutes", { exitCode: EXIT.USAGE, code: "usage" });
      const file = findArtifact(g, artifact);
      const bytes = readFileSync(file);
      const info: ArtifactInfo = checkArtifact(file, bytes);
      const failed = info.checks.filter((k) => !k.ok);
      if (!o.skipLocalChecks && failed.length) {
        if (g.json) printJson({ ok: false, artifact: file, error: { code: failed[0]!.code ?? "local_checks_failed", message: "Local checks failed; nothing was uploaded" }, checks: info.checks });
        else {
          process.stderr.write(`${sym.fail} Local checks failed for ${relative(process.cwd(), file) || file}; nothing was uploaded\n`);
          for (const k of failed) process.stderr.write(`  ${sym.fail} ${k.name}: ${k.message}${k.code ? c.dim(` [${k.code}]`) : ""}\n`);
          process.stderr.write(c.dim("  Fix them and run `tapaworker package` again (or pass --skip-local-checks to let the registry decide).\n"));
        }
        process.exitCode = EXIT.FAILURE;
        return;
      }
      const warned = info.checks.filter((k) => k.warning);
      if (!o.skipLocalChecks && warned.length && !g.json) {
        for (const k of warned) process.stderr.write(`${sym.warn} ${k.name}: ${k.message}${k.code ? c.dim(` [${k.code}]`) : ""}\n`);
      }
      if (!info.id || !info.version) throw new CliError("Cannot read the resource id and version from the artifact", { hint: "Build it with `tapaworker package`." });
      const { client, profile, baseUrl } = await clientFor(o);
      const started = Date.now();
      const kib = `${(info.size / 1024).toFixed(1)} KiB`;
      // Rich terminals get live steps; pipes, CI and --json keep the plain status lines (stderr under --json).
      const fancy = rich(g);
      const say = (line: string) => {
        if (!fancy) note(g, line);
      };
      const s = steps(fancy ? g : { ...g, verbose: false }); // plain mode already prints the status lines below
      if (fancy) header(g, "publish", `${info.id}@${info.version} · profile ${profile}`);
      say(`${sym.arrow} Publishing ${c.bold(`${info.id}@${info.version}`)} to ${baseUrl} ${c.dim(`(profile ${profile}, ${kib})`)}`);
      let upload;
      let sub: Submission;
      try {
        s.step(`Uploading ${kib} to ${baseUrl}`);
        upload = await client
          .createUpload({ resource_id: info.id, version: info.version, size: info.size, sha256: info.sha256, ...(o.request ? { request_id: o.request } : {}) })
          .catch(apiError);
        await client.putUpload(upload, bytes).catch(apiError);
        s.done(`Uploaded ${kib} ${c.dim(`(${upload.upload_id})`)}`);
        say(`${sym.ok} Uploaded ${c.dim(`(${upload.upload_id})`)}`);
        s.step("Submitting for review");
        sub = await client.createSubmission({ upload_id: upload.upload_id, ...(o.notes ? { notes: o.notes } : {}), ...(o.request ? { request_id: o.request } : {}) }).catch(apiError);
        s.done(`Submitted ${c.bold(sub.id)}`);
        say(`${sym.ok} Submitted ${c.bold(sub.id)} ${c.dim(`(${sub.state})`)}`);
        if (o.wait && PENDING.includes(sub.state)) {
          const validating = (state: string) => `Validating in the registry's sandbox ${c.dim(`(${state}, up to ${timeoutMin} min)`)}`;
          s.step(validating(sub.state));
          say(c.dim(`  waiting for validation (up to ${timeoutMin} min)...`));
          sub = await poll(client, sub.id, timeoutMin * 60_000, (x) => {
            s.update(validating(x.state));
            say(c.dim(`  ${x.state}`));
          });
          if (PENDING.includes(sub.state)) {
            s.stop();
            if (fancy) resultLine(g, "warn", `Still ${sub.state} after ${timeoutMin} min; validation carries on without you`);
          } else if (sub.state === "validation_failed") s.fail("Validation failed");
          else s.done("Validation passed");
        }
      } catch (err) {
        s.fail();
        throw err;
      } finally {
        s.stop();
      }
      const ok = sub.state !== "validation_failed";
      if (g.json) {
        printJson({ ok, artifact: file, resource_id: info.id, version: info.version, sha256: info.sha256, content_digest: info.contentDigest ?? null, upload_id: upload.upload_id, submission: sub, timed_out: Boolean(o.wait && PENDING.includes(sub.state)) });
      } else {
        out(g, "");
        printSubmission(g, sub);
        if (sub.state === "in_review" && !fancy) {
          // (In a terminal the live "Validation passed" step already said this.)
          out(g, "");
          resultLine(g, true, `Validation passed in ${duration(Date.now() - started)}. A TapAworker reviewer looks at it next.`);
        }
        nextSteps(
          g,
          PENDING.includes(sub.state)
            ? [[`tapaworker status ${sub.id} --wait`, "follow validation"]]
            : sub.state === "validation_failed"
              ? [
                  ["tapaworker test", "reproduce the failed checks locally"],
                  ["tapaworker package && tapaworker publish", "after the fix, with a new version number"],
                ]
              : [[`tapaworker status ${sub.id}`, "see the reviewer's decision"]],
        );
      }
      process.exitCode = ok ? EXIT.OK : EXIT.FAILURE;
    });

  withProfile(program.command("status <ref>").description("Show a submission's state: a submission id (sub_...) or <id>@<version>"))
    .option("--wait", "wait while validation is still running")
    .option("--timeout <minutes>", "with --wait: give up after this many minutes", "15")
    .action(async (ref: string, o: ProfileOpt & { wait?: boolean; timeout: string }, cmd: Command) => {
      const g = globals(cmd);
      const target = /^sub_/.test(ref) ? undefined : parseRef(ref);
      const { client } = await clientFor(o);
      let sub: Submission | undefined;
      let version: ResourceVersion | undefined;
      if (!target) sub = await client.getSubmission(ref).catch(apiError);
      else {
        const page = await client.listSubmissions({ resource_id: target.id, version: target.version, limit: 1 }).catch(apiError);
        sub = page.items[0];
        if (!sub) version = await client.getVersion(target.id, target.version).catch(apiError);
      }
      if (sub && o.wait && PENDING.includes(sub.state)) sub = await poll(client, sub.id, Number(o.timeout) * 60_000, (s) => note(g, c.dim(`  ${s.state}`)));
      if (g.json) printJson(sub ? { submission: sub } : { version });
      else if (sub) printSubmission(g, sub);
      else if (version) {
        out(g, `${c.dim("resource")}  ${version.resource_id}@${version.version}`);
        out(g, `${c.dim("state")}     ${stateColour(version.state)} ${c.dim(`(${explainState(version.state)})`)}`);
      }
      if (sub?.state === "validation_failed") process.exitCode = EXIT.FAILURE;
    });

  // ---- versions / info / search ------------------------------------------------------------------------------
  withProfile(program.command("versions <resource>").description("List a resource's versions and their states")).action(async (id: string, o: ProfileOpt, cmd: Command) => {
    const g = globals(cmd);
    const rid = parseId(id);
    const { client } = await clientFor(o);
    const page = await client.listVersions(rid).catch(apiError);
    if (g.json) return printJson(page);
    if (!page.items.length) return out(g, `${sym.info} No versions visible for ${id}`);
    out(
      g,
      table([
        [c.dim("version"), c.dim("state"), c.dim("published"), c.dim("note")],
        ...page.items.map((v) => [v.version, stateColour(v.state), v.published_at?.slice(0, 10) ?? "", v.yanked ? `yanked: ${v.yanked.reason}` : v.deprecated ? `deprecated${v.deprecated.replacement ? ` → ${v.deprecated.replacement}` : ""}` : ""]),
      ]),
    );
  });

  withProfile(program.command("info <resource>").description("Show a resource's details (append @version for a specific version)")).action(async (ref: string, o: ProfileOpt, cmd: Command) => {
    const g = globals(cmd);
    const parsed = ref.includes("@") ? parseRef(ref) : { id: parseId(ref), version: undefined };
    const { client } = await clientFor(o);
    const resource = await client.getResource(parsed.id).catch(apiError);
    const which = parsed.version ?? resource.latest_published ?? resource.latest_version ?? undefined;
    const version = which ? await client.getVersion(parsed.id, which).catch(apiError) : undefined;
    if (g.json) return printJson({ resource, version: version ?? null });
    out(g, `${c.bold(resource.name)} ${c.dim(resource.id)}${resource.owned_by_you ? c.dim(" (yours)") : ""}`);
    if (resource.description) out(g, resource.description);
    out(g, "");
    if (resource.owner?.name) out(g, `${c.dim("owner")}        ${resource.owner.name}`);
    out(g, `${c.dim("published")}    ${resource.latest_published ?? "none yet"}`);
    if (version) {
      out(g, `${c.dim("version")}      ${version.version} ${stateColour(version.state)}`);
      if (version.runtime) out(g, `${c.dim("runtime")}      ${version.runtime}`);
      out(g, `${c.dim("permissions")}  ${(version.permissions ?? []).join(", ") || "none"}`);
      if (version.network_allow?.length) out(g, `${c.dim("network")}      ${version.network_allow.join(", ")}`);
      for (const a of version.actions ?? []) out(g, `  ${sym.dot} ${a.id}${a.description ? c.dim(` — ${a.description}`) : ""}${a.requires_approval ? c.yellow(" (needs approval)") : ""}`);
    }
  });

  withProfile(program.command("search <query>").description("Search published resources"))
    .option("--limit <n>", "maximum results (1-50)", "10")
    .action(async (q: string, o: ProfileOpt & { limit: string }, cmd: Command) => {
      const g = globals(cmd);
      const limit = Number(o.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new CliError("--limit must be 1-50", { exitCode: EXIT.USAGE, code: "usage" });
      const { client } = await clientFor(o);
      const page = await client.search(q, limit).catch(apiError);
      if (g.json) return printJson(page);
      if (!page.items.length) return out(g, `${sym.info} Nothing published matches "${q}". \`tapaworker requests list\` shows what TapAworker is looking for.`);
      out(g, table([[c.dim("resource"), c.dim("version"), c.dim("description")], ...page.items.map((h) => [h.id, h.version, h.description ?? h.name])]));
    });

  // ---- yank / deprecate ---------------------------------------------------------------------------------------
  withProfile(program.command("yank <ref>").description("Yank one of your versions (<id>@<version>): it stops running everywhere. Irreversible"))
    .requiredOption("--reason <text>", "why (shown to TapAworker staff and installers)")
    .option("-y, --yes", "do not ask for confirmation (required without a terminal)")
    .action(async (ref: string, o: ProfileOpt & { reason: string; yes?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const { id, version } = parseRef(ref);
      if (o.reason.trim().length < 3) throw new CliError("--reason must be at least 3 characters", { exitCode: EXIT.USAGE, code: "usage" });
      if (!o.yes) {
        if (!interactive(g)) throw new CliError("Yanking is irreversible; pass --yes to confirm", { exitCode: EXIT.USAGE, code: "usage" });
        const ok = await confirm({ message: `Yank ${id}@${version}? Every install stops working at once and this cannot be undone.`, initialValue: false });
        if (isCancel(ok) || !ok) throw new CliError("Cancelled; nothing changed");
      }
      const { client } = await clientFor(o);
      const v = await client.yankVersion(id, version, o.reason.trim()).catch(apiError);
      if (g.json) return printJson({ ok: true, version: v });
      out(g, `${sym.ok} ${id}@${version} is ${stateColour(v.state)}`);
    });

  withProfile(program.command("deprecate <ref>").description("Deprecate one of your published versions (<id>@<version>); existing installs keep working"))
    .option("--replacement <version>", "the version installers should use instead")
    .option("--message <text>", "a short note for installers")
    .action(async (ref: string, o: ProfileOpt & { replacement?: string; message?: string }, cmd: Command) => {
      const g = globals(cmd);
      const { id, version } = parseRef(ref);
      if (o.replacement) parseRef(`${id}@${o.replacement}`);
      const { client } = await clientFor(o);
      const v = await client.deprecateVersion(id, version, { ...(o.replacement ? { replacement: o.replacement } : {}), ...(o.message ? { message: o.message } : {}) }).catch(apiError);
      if (g.json) return printJson({ ok: true, version: v });
      out(g, `${sym.ok} ${id}@${version} is ${stateColour(v.state)}${o.replacement ? c.dim(` (replacement ${o.replacement})`) : ""}`);
    });

  // ---- requests ----------------------------------------------------------------------------------------------
  const requests = program.command("requests").description("Missing resources TapAworker wants built: list, show, claim, release");
  const printRequests = (g: GlobalOptions, items: ResourceRequest[]) => {
    if (!items.length) return out(g, `${sym.info} No requests.`);
    out(g, table([[c.dim("id"), c.dim("status"), c.dim("type"), c.dim("title")], ...items.map((r) => [r.id, r.claimed_by_you ? c.green(`${r.status} (you)`) : r.status, r.suggested_type ?? "", r.title])]));
  };
  withProfile(requests.command("list").description("List open requests (or yours with --mine)"))
    .option("--mine", "requests you have claimed or submitted")
    .action(async (o: ProfileOpt & { mine?: boolean }, cmd: Command) => {
      const g = globals(cmd);
      const { client } = await clientFor(o);
      const page = await client.listRequests(o.mine ? "mine" : "open").catch(apiError);
      if (g.json) return printJson(page);
      printRequests(g, page.items);
    });
  withProfile(requests.command("show <id>").description("Show a request's specification and acceptance criteria")).action(async (id: string, o: ProfileOpt, cmd: Command) => {
    const g = globals(cmd);
    const { client } = await clientFor(o);
    const r = await client.getRequest(id).catch(apiError);
    if (g.json) return printJson(r);
    out(g, `${c.bold(r.title)} ${c.dim(`${r.id}, ${r.status}${r.claim_expires_at ? `, claim expires ${r.claim_expires_at}` : ""}`)}`);
    if (r.spec_md) out(g, `\n${r.spec_md.trim()}`);
    if (r.criteria?.length) {
      out(g, `\n${c.bold("Acceptance criteria")}`);
      for (const k of r.criteria) out(g, `  ${sym.dot} ${k}`);
    }
  });
  withProfile(requests.command("claim <id>").description("Claim a request for 14 days")).action(async (id: string, o: ProfileOpt, cmd: Command) => {
    const g = globals(cmd);
    const { client } = await clientFor(o);
    const r = await client.claimRequest(id).catch(apiError);
    if (g.json) return printJson({ ok: true, request: r });
    out(g, `${sym.ok} Claimed ${r.id}${r.claim_expires_at ? c.dim(` until ${r.claim_expires_at}`) : ""}.`);
    nextSteps(g, [
      [`tapaworker requests show ${r.id}`, "the specification and acceptance criteria"],
      [`tapaworker publish --request ${r.id}`, "when it is built and packaged"],
    ]);
  });
  withProfile(requests.command("release <id>").description("Give a claimed request back")).action(async (id: string, o: ProfileOpt, cmd: Command) => {
    const g = globals(cmd);
    const { client } = await clientFor(o);
    const r = await client.releaseRequest(id).catch(apiError);
    if (g.json) return printJson({ ok: true, request: r });
    out(g, `${sym.ok} Released ${r.id}; it is ${r.status} again.`);
  });

  // ---- not developer commands in this release ---------------------------------------------------------------
  for (const name of ["deploy", "deployment-status", "rollback"]) {
    const cmd = program
      // Hidden from --help (they only explain that TapAworker deploys); they still answer and exit 2.
      .command(`${name} [args...]`, { hidden: true })
      .description("Not available: TapAworker deploys published resources (exits 2)")
      .allowUnknownOption(true);
    cmd.addHelpText("after", `\n${NOT_A_DEVELOPER_COMMAND}\nIt exits with code 2.\n`);
    cmd.action((...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      notAvailable(name, globals(command));
    });
  }
}
