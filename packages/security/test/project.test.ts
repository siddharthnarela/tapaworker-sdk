import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanProject, type Finding, type SecurityReport } from "../src/index.js";
import { materialize, PLANTED } from "./helpers/fixtures.js";

const dirs: string[] = [];
async function fixture(name: string): Promise<string> {
  const d = await materialize(name);
  dirs.push(d);
  return d;
}
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

const rules = (r: SecurityReport) => r.findings.map((f) => `${f.severity}:${f.rule}`);
const at = (r: SecurityReport, rule: string): Finding[] => r.findings.filter((f) => f.rule === rule);

describe("TypeScript project with planted issues", () => {
  let r: SecurityReport;
  beforeAll(async () => {
    r = await scanProject(await fixture("ts-planted"), { offline: true });
  });

  it("fails with block findings", () => {
    expect(r.summary.passed).toBe(false);
    expect(r.summary.block).toBeGreaterThan(5);
    expect(r.target).toMatchObject({ kind: "project", language: "typescript", resourceId: "ts-planted", resourceVersion: "0.1.0" });
  });

  it("finds hard-coded provider secrets and redacts them", () => {
    expect(rules(r)).toContain("block:secret.aws-access-key");
    expect(rules(r)).toContain("block:secret.github-token");
    const aws = at(r, "secret.aws-access-key")[0]!;
    expect(aws).toMatchObject({ file: "src/index.ts", line: 7 });
    expect(JSON.stringify(r)).not.toContain(PLANTED.AWS_KEY);
    expect(JSON.stringify(r)).not.toContain(PLANTED.GITHUB_TOKEN);
  });

  it("flags dangerous APIs", () => {
    expect(rules(r)).toEqual(expect.arrayContaining([
      "block:ts.child-process", "block:ts.eval", "block:ts.new-function", "block:ts.raw-network", "block:ts.env-dump",
      "block:ts.fs-write-outside-tmp", "warn:ts.env-undeclared",
    ]));
    const net = at(r, "ts.raw-network");
    expect(net.map((f) => f.line).sort((a, b) => a! - b!)).toEqual([2, 13]); // axios import + bare fetch()
    expect(at(r, "ts.env-undeclared")[0]!.message).toContain("OPENAI_API_KEY");
    expect(at(r, "ts.eval")).toHaveLength(1); // the comment, the string and the test file are ignored
    expect(at(r, "ts.new-function")).toHaveLength(1);
    expect(at(r, "ts.fs-write-outside-tmp")).toHaveLength(1); // the tmpdir() write is fine
  });

  it("reviews the manifest against the code", () => {
    expect(rules(r)).toEqual(expect.arrayContaining([
      "block:manifest.network-wildcard-shared", // *.github.io
      "info:manifest.network-wildcard", // *.example.org
      "block:manifest.approval-missing", // send_report uses email.send (high, external)
      "block:manifest.secret-not-marked", // auth_token
      "block:manifest.config-undeclared", // ctx.config.get("region")
      "warn:manifest.fetch-host-not-allowed", // api.other.com
      "warn:manifest.risk-understated", // lookup: low but internet.read is medium
      "info:manifest.high-risk-permission",
    ]));
    expect(at(r, "manifest.fetch-host-not-allowed")).toHaveLength(1); // api.example.com is allowed
    expect(at(r, "manifest.config-undeclared")[0]!.message).toContain("region");
  });

  it("blocks a .env file that is not git-ignored", () => {
    expect(rules(r)).toContain("block:secret.dotenv-not-ignored");
  });

  it("records dependency audit as skipped in offline mode, never as passed", () => {
    const dep = r.checks.find((c) => c.id === "dependencies")!;
    expect(dep.status).toBe("skipped");
    expect(dep.note).toMatch(/NOT audited/);
    expect(r.summary.complete).toBe(false);
  });
});

describe("clean TypeScript project", () => {
  it("passes with no block or warn findings", async () => {
    const dir = await fixture("ts-clean");
    const r = await scanProject(dir, { offline: true });
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.summary.passed).toBe(true);
    // .env is the sanctioned local secret store when git-ignored: its contents are not reported.
    expect(JSON.stringify(r)).not.toContain(PLANTED.FAKE_LOCAL_SECRET.slice(0, 12));
  });

  it("fails in strict mode when a check was skipped", async () => {
    const dir = await fixture("ts-clean");
    const r = await scanProject(dir, { offline: true, strict: true });
    expect(r.summary.passed).toBe(false);
    expect(r.summary.block).toBe(0);
  });
});

describe("Python project with planted issues", () => {
  let r: SecurityReport;
  beforeAll(async () => {
    r = await scanProject(await fixture("py-planted"), { offline: true });
  });

  it("finds secrets in code and key files", () => {
    expect(rules(r)).toEqual(expect.arrayContaining([
      "block:secret.slack-token", "block:secret.stripe-live-key", "block:secret.private-key", "warn:secret.generic-high-entropy",
    ]));
    expect(at(r, "secret.private-key")[0]!.file).toBe("keys/deploy.pem");
  });

  it("flags dangerous APIs and ignores docstrings and comments", () => {
    expect(rules(r)).toEqual(expect.arrayContaining([
      "block:py.eval-exec", "block:py.subprocess", "block:py.os-system", "block:py.unsafe-deserialization",
      "block:py.raw-network", "block:py.fs-write-outside-tmp", "warn:py.env-undeclared", "block:py.env-dump",
    ]));
    expect(at(r, "py.eval-exec")).toHaveLength(2);
    expect(at(r, "py.os-system")).toHaveLength(2); // os.system and the `system as run_shell` alias
    expect(at(r, "py.os-system").every((f) => f.line! > 2)).toBe(true);
    expect(at(r, "py.raw-network").map((f) => f.snippet)).toEqual(["import requests"]);
    expect(at(r, "py.fs-write-outside-tmp")).toHaveLength(1);
    const env = at(r, "py.env-undeclared");
    expect(env).toHaveLength(1); // API_KEY is declared; SECRET_THING is not
    expect(env[0]!.message).toContain("SECRET_THING");
  });

  it("reviews the manifest", () => {
    expect(rules(r)).toEqual(expect.arrayContaining([
      "block:manifest.unknown-permission", // crm.wrte
      "block:manifest.network-internal-host", // 169.254.169.254.nip.io and metadata.google.internal
      "block:manifest.approval-missing",
      "block:manifest.config-undeclared",
      "warn:manifest.fetch-host-not-allowed",
    ]));
    expect(at(r, "manifest.network-internal-host")).toHaveLength(2);
  });
});

describe("clean Python project", () => {
  it("passes; test files may use subprocess", async () => {
    const dir = await fixture("py-clean");
    const r = await scanProject(dir, { offline: true });
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.summary.passed).toBe(true);
    expect(r.target.language).toBe("python");
  });
});

describe("projects without a usable manifest", () => {
  it("blocks when the manifest is missing", async () => {
    const dir = await fixture("ts-clean");
    await rm(join(dir, "tapaworker.resource.yaml"));
    const r = await scanProject(dir, { offline: true });
    expect(rules(r)).toContain("block:manifest.missing");
  });

  it("blocks when the manifest is not YAML", async () => {
    const dir = await fixture("ts-clean");
    await writeFile(join(dir, "tapaworker.resource.yaml"), "id: [unclosed\n");
    const r = await scanProject(dir, { offline: true });
    expect(rules(r)).toContain("block:manifest.unparseable");
    expect(rules(r)).not.toContain("block:manifest.missing");
  });
});
