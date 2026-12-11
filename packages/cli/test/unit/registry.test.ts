import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTarGz } from "../../src/lib/tar.js";
import { checkArtifact } from "../../src/lib/publish-checks.js";
import { OPERATIONS, RegistryClient } from "../../src/lib/registry-client.js";
import { BIN, tmp, type Run } from "../helpers.js";
import { loadSpec, startMockRegistry, type MockRegistry } from "../mock-registry.js";

// Built at runtime so no secret-shaped literal sits in the repository.
const TOKEN = ["twp", "abcd1234", "x".repeat(10) + "Secret" + "y".repeat(27)].join("_");

/** Run the built CLI asynchronously (the mock server lives in this process, so spawnSync would deadlock). */
function twa(args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string; cwd?: string } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: opts.cwd ?? process.cwd(),
      env: { ...process.env, NO_COLOR: "1", CI: "1", TAPAWORKER_KEYRING: "file", TAPAWORKER_POLL_INTERVAL_MS: "20", TAPAWORKER_TOKEN: "", ...opts.env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.stdin.end(opts.input ?? "");
    child.on("close", (code) =>
      resolve({
        code,
        stdout,
        stderr,
        json<T>() {
          return JSON.parse(stdout) as T;
        },
      }),
    );
  });
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** A minimal artifact laid out as spec/artifact.md describes (checksums, content digest, test report). */
function makeArtifact(
  dir: string,
  o: { id: string; version: string; permissions?: string[]; runtime?: { language: string; version: string } | null; result?: string; extra?: Record<string, unknown>; skillDoc?: string; docs?: Record<string, string> },
): string {
  const files: Record<string, Buffer> = {
    "tapaworker.resource.yaml": Buffer.from(`id: ${o.id}\nversion: ${o.version}\n`),
    "code/index.mjs": Buffer.from("export default {};\n"),
    "test-results.json": Buffer.from(JSON.stringify({ format: "tapaworker.test-report/1", result: o.result ?? "READY_FOR_REVIEW" })),
    "sbom.json": Buffer.from("{}"),
    ...(o.skillDoc !== undefined ? { "docs/SKILL.md": Buffer.from(o.skillDoc) } : {}),
    ...Object.fromEntries(Object.entries(o.docs ?? {}).map(([k, v]) => [`docs/${k}`, Buffer.from(v)])),
  };
  const lines = (names: string[]) => names.sort().map((p) => `${sha(files[p]!)}  ${p}`);
  const digest = "sha256:" + sha(lines(Object.keys(files)).join("\n") + "\n");
  const manifest = {
    schema_version: "1.0",
    id: o.id,
    version: o.version,
    type: "tool",
    ...(o.runtime === null ? {} : { runtime: o.runtime ?? { language: "typescript", version: "22", entry: "src/index.ts" } }),
    permissions: o.permissions ?? ["internet.read"],
    network: { allow: ["api.example.com"] },
    actions: [{ id: "lookup", permissions: o.permissions ?? ["internet.read"] }],
    artifact: { format: "tapaworker.artifact/1", spec_version: "1.0.0", content_digest: digest, built_at: "1970-01-01T00:00:00Z" },
    ...(o.extra ?? {}),
  };
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest));
  files["checksums.sha256"] = Buffer.from(lines(Object.keys(files)).join("\n") + "\n");
  const tgz = createTarGz(Object.entries(files).map(([path, data]) => ({ path, data })), 0);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${o.id}-${o.version}.tapaworker.tgz`);
  writeFileSync(file, tgz);
  return file;
}

describe("registry client and spec/registry-api.yaml", () => {
  it("covers exactly the spec's operations, methods and paths", () => {
    const spec = loadSpec();
    const fromSpec = Object.entries(spec.paths).flatMap(([path, ops]) => Object.entries(ops).map(([m, op]) => [op.operationId, m.toUpperCase(), path]));
    const fromClient = Object.entries(OPERATIONS).map(([op, [m, path]]) => [op, m, path]);
    expect(fromClient.sort()).toEqual(fromSpec.sort());
  });

  it("percent-encodes path parameters and drops empty query values", () => {
    const client = new RegistryClient({ baseUrl: "https://api.example.com/registry/" });
    expect(client.url("getVersion", { resource_id: "a-b", version: "1.0.0-rc.1" })).toBe("https://api.example.com/registry/v1/resources/a-b/versions/1.0.0-rc.1");
    expect(client.url("search", {}, { q: "a b", limit: undefined })).toBe("https://api.example.com/registry/v1/search?q=a+b");
  });

  it("local publish checks catch what the registry would refuse", () => {
    const dir = tmp();
    expect(checkArtifact(makeArtifact(dir, { id: "good-tool", version: "1.0.0" }), readFileSync(join(dir, "good-tool-1.0.0.tapaworker.tgz"))).checks.filter((c) => !c.ok)).toEqual([]);
    const files = makeArtifact(dir, { id: "files-tool", version: "1.0.0", permissions: ["files.read"] });
    expect(checkArtifact(files, readFileSync(files)).checks.find((c) => !c.ok)?.code).toBe("permission_not_supported_yet");
    // Platform-mediated permissions are supported since spec 1.1.
    const crm = makeArtifact(dir, { id: "crm-tool", version: "1.0.0", permissions: ["crm.read", "email.send", "knowledge.write", "calendar.write"] });
    expect(checkArtifact(crm, readFileSync(crm)).checks.filter((c) => !c.ok)).toEqual([]);
    // Dependencies are supported; a self-dependency or an unbounded range is not.
    const deps = makeArtifact(dir, { id: "dep-tool", version: "1.0.0", extra: { dependencies: { resources: [{ id: "crm-lookup", version: "^1.2.0" }] } } });
    expect(checkArtifact(deps, readFileSync(deps)).checks.filter((c) => !c.ok)).toEqual([]);
    const selfDep = makeArtifact(dir, { id: "self-tool", version: "1.0.0", extra: { dependencies: { resources: [{ id: "self-tool", version: "^1.0.0" }] } } });
    expect(checkArtifact(selfDep, readFileSync(selfDep)).checks.find((c) => !c.ok)?.code).toBe("dependency_invalid");
    // Workflow when / retry: warnings (the registry refuses them), not local failures.
    const flow = makeArtifact(dir, {
      id: "flow-tool",
      version: "1.0.0",
      extra: { type: "workflow", steps: [{ id: "a", uses: "action:lookup", when: "input.x" }, { id: "b", uses: "action:lookup", on_error: "retry" }] },
    });
    const flowChecks = checkArtifact(flow, readFileSync(flow)).checks;
    expect(flowChecks.filter((c) => !c.ok)).toEqual([]);
    expect(flowChecks.filter((c) => c.warning).map((c) => c.code)).toEqual(["workflow_branch_not_supported", "workflow_retry_not_supported"]);
    const py311 = makeArtifact(dir, { id: "old-tool", version: "1.0.0", runtime: { language: "python", version: "3.11" } });
    expect(checkArtifact(py311, readFileSync(py311)).checks.find((c) => !c.ok)?.code).toBe("runtime_not_supported");
    // Content-only skills (spec 1.4): publishable with at least 3 evals; nothing else without a runtime.
    const evals = [1, 2, 3].map((n) => ({ name: `case ${n}`, messages: ["hi"], expect: { reply_contains: ["hello"] } }));
    const doc = "# Quiet\n## When to use\nx\n## Method\nx\n## Hard rules\nx\n## Output format\nx\n## Examples\nx\n";
    const skill = makeArtifact(dir, { id: "quiet-skill", version: "1.0.0", runtime: null, permissions: [], skillDoc: doc, extra: { type: "skill", actions: [], instructions: "SKILL.md", evals } });
    expect(checkArtifact(skill, readFileSync(skill)).checks.filter((c) => !c.ok)).toEqual([]);
    const loose = makeArtifact(dir, { id: "loose-skill", version: "1.0.0", runtime: null, permissions: [], skillDoc: "# Loose\nJust do it.", extra: { type: "skill", actions: [], instructions: "SKILL.md", evals } });
    expect(checkArtifact(loose, readFileSync(loose)).checks.find((c) => !c.ok)?.code).toBe("skill_sections_missing");
    const thin = makeArtifact(dir, { id: "thin-skill", version: "1.0.0", runtime: null, permissions: [], skillDoc: doc, extra: { type: "skill", actions: [], instructions: "SKILL.md", evals: evals.slice(0, 2) } });
    expect(checkArtifact(thin, readFileSync(thin)).checks.find((c) => !c.ok)?.code).toBe("evals_required");
    // Policies (spec 1.5): no runtime, at least 3 evals.
    const policy = { summary: "Never promise refunds; a colleague reviews refund requests.", rules: [] };
    const pol = makeArtifact(dir, { id: "no-refunds", version: "1.0.0", runtime: null, permissions: [], extra: { type: "policy", policy, evals } });
    expect(checkArtifact(pol, readFileSync(pol)).checks.filter((c) => !c.ok)).toEqual([]);
    const polThin = makeArtifact(dir, { id: "few-refunds", version: "1.0.0", runtime: null, permissions: [], extra: { type: "policy", policy, evals: evals.slice(0, 1) } });
    expect(checkArtifact(polThin, readFileSync(polThin)).checks.find((c) => !c.ok)?.code).toBe("evals_required");
    // Roles (spec 1.6): no runtime, at least 3 evals.
    const roleBlock = { base: "email_followup_assistant", title: "clinic follow-up assistant", duties: ["Follow up with patients", "Offer a consultation"] };
    const role = makeArtifact(dir, { id: "clinic-role", version: "1.0.0", runtime: null, permissions: [], extra: { type: "role", role: roleBlock, evals } });
    expect(checkArtifact(role, readFileSync(role)).checks.filter((c) => !c.ok)).toEqual([]);
    // Voices (spec 1.7): no runtime, no evals needed.
    const voiceBlock = { provider: "elevenlabs", voice_id: "EXAVITQu4vr4xnSDxMaL", languages: ["en"] };
    const voice = makeArtifact(dir, { id: "warm-voice", version: "1.0.0", runtime: null, permissions: [], extra: { type: "voice", voice: voiceBlock } });
    expect(checkArtifact(voice, readFileSync(voice)).checks.filter((c) => !c.ok)).toEqual([]);
    // Packaged Workers (spec 1.8): no runtime, 3 evals, every bundled skill file with the sections.
    const workerBlock = { pitch: "Follows up with every patient and books consultations.", role: roleBlock,
      skills: [{ id: "treatment_follow_up", name: "Treatment follow-up", description: "How to follow up after a question.", instructions: "TREATMENT.md" }] };
    const pkg = makeArtifact(dir, { id: "clinic-helper", version: "1.0.0", runtime: null, permissions: [], docs: { "TREATMENT.md": doc }, extra: { type: "worker", worker: workerBlock, evals } });
    expect(checkArtifact(pkg, readFileSync(pkg)).checks.filter((c) => !c.ok)).toEqual([]);
    const pkgBad = makeArtifact(dir, { id: "clinic-helper2", version: "1.0.0", runtime: null, permissions: [], docs: { "TREATMENT.md": "# loose" }, extra: { type: "worker", worker: workerBlock, evals } });
    expect(checkArtifact(pkgBad, readFileSync(pkgBad)).checks.find((c) => !c.ok)?.code).toBe("skill_sections_missing");
    const bare = makeArtifact(dir, { id: "bare-tool", version: "1.0.0", runtime: null });
    expect(checkArtifact(bare, readFileSync(bare)).checks.find((c) => !c.ok)?.code).toBe("runtime_not_supported");
    const notReady = makeArtifact(dir, { id: "red-tool", version: "1.0.0", result: "NOT_READY" });
    expect(checkArtifact(notReady, readFileSync(notReady)).checks.find((c) => !c.ok)?.code).toBe("not_ready");
    const bytes = readFileSync(join(dir, "good-tool-1.0.0.tapaworker.tgz"));
    expect(checkArtifact(join(dir, "renamed.tgz"), bytes).checks.find((c) => !c.ok)?.code).toBe("artifact_name_mismatch");
    expect(checkArtifact(join(dir, "x.tgz"), Buffer.from("nope")).checks.find((c) => !c.ok)?.code).toBe("artifact_invalid");
  });
});

describe("registry commands against a mock built from the OpenAPI spec", () => {
  let mock: MockRegistry;
  let env: NodeJS.ProcessEnv;
  let dist: string;

  beforeAll(async () => {
    mock = await startMockRegistry({ token: TOKEN });
    env = { TAPAWORKER_CONFIG_DIR: tmp(), TAPAWORKER_BASE_URL: mock.url };
    dist = tmp();
  });
  afterAll(async () => {
    expect(mock.violations).toEqual([]);
    await mock.close();
  });

  it("login verifies the token with whoami, stores it and never prints it", async () => {
    const bad = await twa(["login", "--token-stdin", "--json"], { env, input: TOKEN.replace("abcd1234", "zzzz9999") + "\n" });
    expect(bad.code).toBe(1);
    expect(bad.json()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect((await twa(["whoami", "--json"], { env })).json()).toMatchObject({ token_stored: false });
    const shape = await twa(["login", "--token-stdin"], { env, input: "twk_live_0123456789abcdef\n" });
    expect(shape.code).toBe(1);
    expect(shape.stderr).toContain("start with twp_");

    const login = await twa(["login", "--token-stdin", "--json"], { env, input: TOKEN + "\n" });
    expect(login.code).toBe(0);
    expect(login.json()).toMatchObject({ ok: true, verified: true, store: "encrypted-file", identity: { email: "alice@example.com" } });
    expect(login.stdout + login.stderr).not.toContain(TOKEN);
    expect(readFileSync(join(env.TAPAWORKER_CONFIG_DIR!, "credentials.enc.json"), "utf8")).not.toContain(TOKEN);

    const who = await twa(["whoami"], { env });
    expect(who.code).toBe(0);
    expect(who.stdout).toContain("alice@example.com");
    expect(who.stdout).toContain("registry:publish");
    expect(who.stdout + who.stderr).not.toContain(TOKEN);
    expect(mock.log.filter((l) => l.path === "/v1/whoami").every((l) => l.apiHeader === "1")).toBe(true);
  });

  it("publish --wait uploads with checksum headers (never the token), submits and reports in_review", async () => {
    const file = makeArtifact(dist, { id: "weather-tool", version: "1.0.0" });
    const r = await twa(["publish", file, "--wait", "--notes", "first", "--json"], { env });
    expect(r.code, r.stderr).toBe(0);
    const j = r.json<{ ok: boolean; submission: { id: string; state: string; notes: string }; sha256: string }>();
    expect(j).toMatchObject({ ok: true, resource_id: "weather-tool", version: "1.0.0", submission: { state: "in_review", notes: "first" } });
    expect(j.sha256).toBe(sha(readFileSync(file)));
    const put = mock.log.find((l) => l.method === "PUT");
    expect(put).toMatchObject({ auth: false });
    expect(r.stdout + r.stderr).not.toContain(TOKEN);

    const again = await twa(["publish", file, "--json"], { env });
    expect(again.code).toBe(1);
    expect(again.json()).toMatchObject({ error: { code: "version_exists" } });
    expect(again.stderr + again.stdout).not.toContain(TOKEN);

    const status = await twa(["status", j.submission.id, "--json"], { env });
    expect(status.json()).toMatchObject({ submission: { state: "in_review" } });
    const byRef = await twa(["status", "weather-tool@1.0.0"], { env });
    expect(byRef.stdout).toContain("in_review");

    // Seen on staging (2026-12-08): a report without `checks` crashed the command after a successful publish.
    const sub = mock.state.submissions.find((x) => x.id === j.submission.id)!;
    const [report, seen] = [sub.report, mock.violations.length];
    sub.report = { outcome: "in_review", sections: [{ name: "Security Checks", status: "passed", checks: [] }] };
    const odd = await twa(["status", j.submission.id], { env });
    expect(odd.code, odd.stderr).toBe(0);
    expect(odd.stdout).toContain("in_review");
    expect(odd.stderr + odd.stdout).not.toContain("Cannot read properties");
    sub.report = report;
    mock.violations.length = seen; // that answer was off-spec on purpose
  });

  it("publish finds dist/<id>-<version>.tapaworker.tgz in the project and fails with the report when validation fails", async () => {
    const project = tmp();
    writeFileSync(join(project, "tapaworker.resource.yaml"), "id: bad-tool\nversion: 2.0.0\n");
    makeArtifact(join(project, "dist"), { id: "bad-tool", version: "2.0.0" });
    const r = await twa(["publish", "--wait"], { env, cwd: project });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("validation_failed");
    expect(r.stdout).toContain("conformance_failed");
  });

  it("local checks stop unsupported permissions before anything is uploaded", async () => {
    const before = mock.log.length;
    const file = makeArtifact(dist, { id: "files-tool", version: "1.0.0", permissions: ["files.read"] });
    const r = await twa(["publish", file, "--json"], { env });
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ ok: false, error: { code: "permission_not_supported_yet" } });
    expect(mock.log.length).toBe(before);
    const skipped = await twa(["publish", file, "--skip-local-checks", "--json"], { env });
    expect(skipped.code).toBe(0);
  });

  it("versions, info, search, deprecate and yank", async () => {
    expect((await twa(["search", "bob", "--json"], { env })).json()).toMatchObject({ items: [{ id: "bob-tool", version: "1.0.0" }] });
    const info = await twa(["info", "bob-tool"], { env });
    expect(info.stdout).toContain("internet.read");
    expect(info.stdout).toContain("lookup");
    expect((await twa(["versions", "weather-tool", "--json"], { env })).json()).toMatchObject({ items: [{ version: "1.0.0", state: "in_review" }] });

    // Someone else's resource: not the owner.
    expect((await twa(["deprecate", "bob-tool@1.0.0", "--json"], { env })).json()).toMatchObject({ error: { code: "forbidden" } });
    // Pretend review published it, then deprecate and yank.
    mock.state.versions.find((v) => v.resource_id === "weather-tool")!.state = "published";
    expect((await twa(["deprecate", "weather-tool@1.0.0", "--message", "use 2", "--json"], { env })).json()).toMatchObject({ ok: true, version: { state: "deprecated" } });
    const noYes = await twa(["yank", "weather-tool@1.0.0", "--reason", "broken"], { env });
    expect(noYes.code).toBe(64);
    const yank = await twa(["yank", "weather-tool@1.0.0", "--reason", "leaks data", "--yes", "--json"], { env });
    expect(yank.json()).toMatchObject({ ok: true, version: { state: "yanked", yanked: { reason: "leaks data" } } });
    expect((await twa(["yank", "weather-tool@1.0.0", "--reason", "again", "--yes", "--json"], { env })).json()).toMatchObject({ error: { code: "invalid_state" } });
    expect((await twa(["info", "Not An Id"], { env })).code).toBe(64);
  });

  it("requests list, show, claim and release", async () => {
    expect((await twa(["requests", "list", "--json"], { env })).json()).toMatchObject({ items: [{ id: "req_open1", status: "open" }] });
    expect((await twa(["requests", "show", "req_open1"], { env })).stdout).toContain("handles unknown cities");
    expect((await twa(["requests", "claim", "req_open1", "--json"], { env })).json()).toMatchObject({ request: { status: "claimed", claimed_by_you: true } });
    expect((await twa(["requests", "list", "--mine", "--json"], { env })).json()).toMatchObject({ items: [{ id: "req_open1" }] });
    expect((await twa(["requests", "release", "req_open1", "--json"], { env })).json()).toMatchObject({ request: { status: "open" } });
    expect((await twa(["requests", "release", "req_open1", "--json"], { env })).json()).toMatchObject({ error: { code: "request_unavailable" } });
  });

  it("explains 426 (upgrade the CLI) and rate limits", async () => {
    mock.force.set("GET /v1/whoami", [426, { error: { code: "api_version_unsupported", message: "API version 1 is no longer supported" } }]);
    const r = await twa(["whoami"], { env });
    mock.force.delete("GET /v1/whoami");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("npm install -g @tapaworker/cli@latest");
    mock.force.set("GET /v1/search", [429, { error: { code: "rate_limited", message: "Slow down" } }, { "retry-after": "120" }]);
    const limited = await twa(["search", "x", "--json"], { env });
    mock.force.delete("GET /v1/search");
    expect(limited.json()).toMatchObject({ error: { code: "rate_limited" } });
  });
});

describe("profiles and commands that are not available", () => {
  it("migrates the 0.1.x default base URL and has a built-in staging profile", async () => {
    const config = tmp();
    writeFileSync(join(config, "config.json"), JSON.stringify({ current_profile: "default", profiles: { default: { base_url: "https://api.tapaworker.in" } } }));
    const env = { TAPAWORKER_CONFIG_DIR: config, TAPAWORKER_BASE_URL: "" };
    expect((await twa(["whoami", "--offline", "--json"], { env })).json()).toMatchObject({ base_url: "https://api.tapaworker.in/registry", token_stored: false });
    expect((await twa(["whoami", "--offline", "--json", "--profile", "staging"], { env })).json()).toMatchObject({ base_url: "https://staging-api.tapaworker.in/registry" });
  });

  it("deploy, deployment-status and rollback exit 2 and say why", async () => {
    for (const args of [["deploy", "x@1.0.0"], ["deployment-status", "d1"], ["rollback", "x", "--to", "1.0.0"]]) {
      const r = await twa(args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stderr).toContain("not a developer command");
    }
    expect((await twa(["deploy", "--json"])).json()).toMatchObject({ ok: false, error: { code: "not_available" } });
  });

  it("commands that need a token say how to log in", async () => {
    const r = await twa(["versions", "weather-tool"], { env: { TAPAWORKER_CONFIG_DIR: tmp(), TAPAWORKER_BASE_URL: "http://127.0.0.1:9/registry" } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("tapaworker login --token");
  });
});
