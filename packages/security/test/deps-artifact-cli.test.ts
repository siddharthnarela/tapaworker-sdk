import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli, scanArtifact, scanProject, type ExecFn, type ExecResult } from "../src/index.js";
import { materialize, makeTgz, PLANTED, type TarInput } from "./helpers/fixtures.js";

const cleanup: string[] = [];
afterAll(async () => {
  await Promise.all(cleanup.map((d) => rm(d, { recursive: true, force: true })));
});
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "tw-sec-test-"));
  cleanup.push(d);
  return d;
}

/** Fake exec: answers by command line, records calls. */
function fakeExec(answers: Record<string, ExecResult>): ExecFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (cmd: string, args: string[]) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    for (const [k, v] of Object.entries(answers)) if (line.startsWith(k)) return v;
    return { code: null, stdout: "", stderr: "not found", missing: true };
  }) as unknown as ExecFn & { calls: string[] };
  fn.calls = calls;
  return fn;
}

const NPM_AUDIT = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {
    lodash: { name: "lodash", severity: "high", isDirect: true, range: "<4.17.21", fixAvailable: true,
      via: [{ source: 1, name: "lodash", title: "Prototype pollution", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc", severity: "high" }] },
    minimist: { name: "minimist", severity: "moderate", isDirect: false, fixAvailable: false, via: ["lodash"] },
    debug: { name: "debug", severity: "low", isDirect: false, fixAvailable: true, via: [{ title: "ReDoS", url: "https://github.com/advisories/GHSA-dddd-eeee-ffff", severity: "low" }] },
  },
});

describe("dependency audit", () => {
  it("maps npm audit severities to block/warn/info", async () => {
    const dir = await materialize("ts-clean");
    cleanup.push(dir);
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { lodash: "4.17.0" } }));
    await writeFile(join(dir, "package-lock.json"), "{}");
    const exec = fakeExec({ "npm audit": { code: 1, stdout: NPM_AUDIT, stderr: "" } });
    const r = await scanProject(dir, { exec });
    expect(exec.calls).toEqual(["npm audit --json --package-lock-only --omit=dev"]);
    const deps = r.findings.filter((f) => f.check === "dependencies");
    expect(deps.map((f) => `${f.severity}:${f.message.split(":")[0]}`)).toEqual(["block:lodash (<4.17.21)", "warn:minimist", "info:debug"]);
    expect(deps[0]!.message).toContain("GHSA-aaaa-bbbb-cccc");
    expect(r.checks.find((c) => c.id === "dependencies")).toMatchObject({ status: "ran" });
    expect(r.summary.passed).toBe(false);
  });

  it("skips (never passes) without a lockfile", async () => {
    const dir = await tmp();
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { a: "1.0.0" } }));
    const r = await scanProject(dir, { exec: fakeExec({}), checks: ["dependencies"] });
    expect(r.checks.find((c) => c.id === "dependencies")).toMatchObject({ status: "skipped" });
    expect(r.summary.complete).toBe(false);
  });

  it("reports npm audit errors as errors", async () => {
    const dir = await tmp();
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { a: "1.0.0" } }));
    await writeFile(join(dir, "package-lock.json"), "{}");
    const exec = fakeExec({ "npm audit": { code: 1, stdout: JSON.stringify({ error: { code: "ENOTFOUND", summary: "network down" } }), stderr: "" } });
    const r = await scanProject(dir, { exec, checks: ["dependencies"] });
    expect(r.checks.find((c) => c.id === "dependencies")).toMatchObject({ status: "error", note: "npm audit failed: network down" });
  });

  it("says pip-audit is missing instead of passing", async () => {
    const dir = await tmp();
    await writeFile(join(dir, "tapaworker.resource.yaml"), "id: py\nruntime: {language: python}\n");
    await writeFile(join(dir, "requirements.txt"), "requests==2.0.0\n");
    const r = await scanProject(dir, { exec: fakeExec({}), checks: ["dependencies"], strict: true });
    const dep = r.checks.find((c) => c.id === "dependencies")!;
    expect(dep.status).toBe("skipped");
    expect(dep.note).toMatch(/pip-audit is not installed/);
    expect(r.summary.passed).toBe(false); // strict
  });

  it("parses pip-audit output", async () => {
    const dir = await tmp();
    await writeFile(join(dir, "tapaworker.resource.yaml"), "id: py\nruntime: {language: python}\n");
    await writeFile(join(dir, "requirements.txt"), "jinja2==2.0\nfoo==1.0\n");
    const out = JSON.stringify({ dependencies: [
      { name: "jinja2", version: "2.0", vulns: [{ id: "PYSEC-2019-217", fix_versions: ["2.10.1"], aliases: ["CVE-2019-10906"], description: "Sandbox escape" }] },
      { name: "foo", version: "1.0", vulns: [{ id: "GHSA-xxxx", fix_versions: [], aliases: [] }] },
    ], fixes: [] });
    const exec = fakeExec({ "pip-audit --version": { code: 0, stdout: "pip-audit 2.9.0", stderr: "" }, "pip-audit -r": { code: 1, stdout: out, stderr: "" } });
    const r = await scanProject(dir, { exec, checks: ["dependencies"] });
    expect(exec.calls[1]).toBe("pip-audit -r requirements.txt --format json --progress-spinner off");
    expect(r.findings.map((f) => `${f.severity}:${f.message.slice(0, 20)}`)).toEqual(["block:jinja2 2.0: PYSEC-20", "warn:foo 1.0: GHSA-xxxx"]);
    expect(r.checks.find((c) => c.id === "dependencies")).toMatchObject({ status: "ran", tool: "pip-audit 2.9.0" });
  });
});

// ------------------------------------------------------------------ artifacts

function sha(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Build an artifact the way spec/artifact.md describes, optionally tampering with it afterwards. */
function artifact(code: Record<string, string>, opts: { tamper?: boolean; extra?: TarInput[]; manifest?: Record<string, unknown> } = {}): Buffer {
  const files: Record<string, string> = {
    "tapaworker.resource.yaml": "id: art\n",
    "test-results.json": JSON.stringify({ format: "tapaworker.test-report/1", result: "READY_FOR_REVIEW" }),
    "sbom.json": JSON.stringify({ bomFormat: "CycloneDX", specVersion: "1.5" }),
    "provenance.json": JSON.stringify({ format: "tapaworker.provenance/1" }),
  };
  for (const [p, c] of Object.entries(code)) files[`code/${p}`] = c;
  const lines = Object.entries(files).map(([p, c]) => `${sha(c)}  ${p}`).sort((a, b) => (a.split("  ")[1]! < b.split("  ")[1]! ? -1 : 1));
  const digest = `sha256:${sha(`${lines.join("\n")}\n`)}`;
  const manifest = JSON.stringify({
    schema_version: "1.0", id: "art", version: "1.0.0", type: "tool", runtime: { language: "python", version: "3.12", entry: "src/resource.py" },
    permissions: [], actions: [], artifact: { format: "tapaworker.artifact/1", content_digest: digest }, ...opts.manifest,
  });
  const all: Record<string, string> = { ...files, "manifest.json": manifest };
  const sums = Object.entries(all).map(([p, c]) => `${sha(c)}  ${p}`).sort((a, b) => (a.split("  ")[1]! < b.split("  ")[1]! ? -1 : 1)).join("\n") + "\n";
  if (opts.tamper) all["code/src/resource.py"] = `${all["code/src/resource.py"] ?? ""}\nimport subprocess\n`;
  return makeTgz([
    ...Object.entries({ ...all, "checksums.sha256": sums }).map(([path, data]) => ({ path, data })),
    ...(opts.extra ?? []),
  ]);
}

async function scanTgz(buf: Buffer) {
  const dir = await tmp();
  const p = join(dir, "art-1.0.0.tapaworker.tgz");
  await writeFile(p, buf);
  return scanArtifact(p, { offline: true });
}

describe("artifact scan", () => {
  it("verifies checksums and content digest of a well-formed artifact", async () => {
    const r = await scanTgz(artifact({ "src/resource.py": "def run(data, ctx):\n    return {}\n" }));
    expect(r.checks.find((c) => c.id === "artifact")!.note).toMatch(/verified 6 of 6 checksums; content_digest ok/);
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.target).toMatchObject({ kind: "artifact", resourceId: "art", language: "python" });
  });

  it("detects tampering after packaging", async () => {
    const r = await scanTgz(artifact({ "src/resource.py": "def run(data, ctx):\n    return {}\n" }, { tamper: true }));
    expect(r.findings.map((f) => f.rule)).toEqual(expect.arrayContaining(["artifact.checksum-mismatch", "py.subprocess"]));
  });

  it("rejects path traversal, symlinks, packaged .env and secrets in code", async () => {
    const r = await scanTgz(artifact(
      { "src/resource.py": `KEY = "${PLANTED.AWS_KEY}"\n`, ".env": "A=1\n" },
      { extra: [{ path: "../escape.txt", data: "x" }, { path: "code/link", type: "symlink", linkName: "/etc/passwd" }] },
    ));
    const rules = r.findings.map((f) => f.rule);
    expect(rules).toEqual(expect.arrayContaining([
      "artifact.unsafe-path", "artifact.special-entry", "secret.dotenv-packaged", "secret.aws-access-key",
    ]));
    expect(r.summary.passed).toBe(false);
  });

  it("does not run static rules on the TypeScript bundle, and says why dependencies were not audited", async () => {
    const r = await scanArtifact(await (async () => {
      const dir = await tmp();
      const p = join(dir, "a.tgz");
      await writeFile(p, artifact({ "index.mjs": "const f = new Function('x'); fetch('https://x');" }, { manifest: { runtime: { language: "typescript", version: "22", entry: "src/index.ts" } } }));
      return p;
    })(), {});
    expect(r.findings.filter((f) => f.check === "static")).toEqual([]);
    expect(r.checks.find((c) => c.id === "dependencies")!.note).toMatch(/bundled into code\/index.mjs/);
  });
});

// ------------------------------------------------------------------ CLI

function io() {
  const out = { stdout: "", stderr: "" };
  return { out, io: { stdout: (s: string) => { out.stdout += s; }, stderr: (s: string) => { out.stderr += s; }, isTTY: false } };
}

describe("CLI", () => {
  it("exits 1 on block findings and prints a summary", async () => {
    const dir = await materialize("ts-planted");
    cleanup.push(dir);
    const { out, io: o } = io();
    expect(await runCli([dir, "--offline"], o)).toBe(1);
    expect(out.stdout).toContain("BLOCK ts.eval");
    expect(out.stdout).toContain("SKIPPED dependencies");
    expect(out.stdout).toMatch(/FAILED \(\d+ block/);
  });

  it("exits 0 for a clean project and writes JSON", async () => {
    const dir = await materialize("py-clean");
    cleanup.push(dir);
    const { out, io: o } = io();
    const reportPath = join(dir, "report.json");
    expect(await runCli([dir, "--offline", "--json", "--out", reportPath], o)).toBe(0);
    const parsed = JSON.parse(out.stdout) as { schema: string; summary: { passed: boolean } };
    expect(parsed.schema).toBe("tapaworker.security-report/1");
    expect(parsed.summary.passed).toBe(true);
  });

  it("exits 1 with --strict when a check is skipped", async () => {
    const dir = await materialize("py-clean");
    cleanup.push(dir);
    const { io: o } = io();
    expect(await runCli([dir, "--offline", "--strict"], o)).toBe(1);
  });

  it("exits 2 on usage errors", async () => {
    const { out, io: o } = io();
    expect(await runCli(["--checks", "nope"], o)).toBe(2);
    expect(out.stderr).toContain("unknown check");
    expect(await runCli(["/does/not/exist"], o)).toBe(2);
  });
});
