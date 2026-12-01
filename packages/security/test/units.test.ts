import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { CODE, COMMENT, STRING, maskJs, maskPy } from "../src/lexer.js";
import { scanSecrets, redact, shannonEntropy, isDotenv } from "../src/checks/secrets.js";
import { scanManifest, hostAllowed } from "../src/checks/manifest.js";
import { scanStatic } from "../src/checks/static.js";
import { applyAllowlist, globToRegExp, parseAllowlist } from "../src/allowlist.js";
import { PERMISSIONS } from "../src/vocabulary.generated.js";
import type { ManifestLike, ScanContext, SourceFile } from "../src/types.js";
import { fakeChars, PLANTED } from "./helpers/fixtures.js";

const here = dirname(fileURLToPath(import.meta.url));

function ctx(files: Array<Partial<SourceFile> & { path: string; content: string }>, manifest?: ManifestLike, extra: Partial<ScanContext> = {}): ScanContext {
  const allow = manifest?.network?.allow;
  const cfg = manifest?.configuration as { required?: Array<{ key: string }>; optional?: Array<{ key: string }> } | undefined;
  return {
    root: "/x", kind: "project", language: "typescript",
    files: files.map((f) => ({ isTest: false, ...f })),
    manifest, manifestFile: "tapaworker.resource.yaml", manifestText: undefined,
    declaredConfig: new Set([...(cfg?.required ?? []), ...(cfg?.optional ?? [])].map((e) => e.key)),
    networkAllow: Array.isArray(allow) ? (allow as string[]) : [],
    dotenvIgnored: true,
    ...extra,
  };
}

function action(over: Record<string, unknown>): Record<string, unknown> {
  return { id: "act", permissions: [], side_effects: "none", risk: "low", requires_approval: false, idempotent: true, ...over };
}

describe("lexer", () => {
  it("classifies JS comments, strings, templates and regexes", () => {
    const src = 'const a = "x"; // c\nconst r = /ab+c/g; const t = `t ${eval(1)} u`;';
    const m = maskJs(src);
    expect(m[src.indexOf('"x"') + 1]).toBe(STRING);
    expect(m[src.indexOf("// c") + 3]).toBe(COMMENT);
    expect(m[src.indexOf("ab+c")]).toBe(STRING);
    expect(m[src.indexOf("eval")]).toBe(CODE); // template expression is code
    expect(m[src.indexOf(" u`")]).toBe(STRING);
    expect(m[src.indexOf("const r")]).toBe(CODE);
  });

  it("treats division as code, not a regex", () => {
    const src = "const x = a / b; eval(y) / 2;";
    expect(maskJs(src)[src.indexOf("eval")]).toBe(CODE);
  });

  it("classifies Python comments, prefixed and triple-quoted strings", () => {
    const src = 'x = rb"\\d" # eval(\n"""doc\nexec(\n"""\nf\'{a}\'\nexec(y)';
    const m = maskPy(src);
    expect(m[src.indexOf("\\d")]).toBe(STRING);
    expect(m[src.indexOf("# eval") + 2]).toBe(COMMENT);
    expect(m[src.indexOf("exec(\n")]).toBe(STRING);
    expect(m[src.lastIndexOf("exec(y)")]).toBe(CODE);
  });
});

describe("secret patterns", () => {
  const scan = (content: string, path = "src/a.ts") => scanSecrets(ctx([{ path, content }]));

  it.each([
    ["secret.aws-access-key", `k = "${PLANTED.AWS_KEY}"`],
    ["secret.aws-secret-key", `aws_secret_access_key = "${fakeChars(40, 3)}"`],
    ["secret.github-token", `t = "${PLANTED.GITHUB_TOKEN}"`],
    ["secret.slack-token", `t = "${PLANTED.SLACK_TOKEN}"`],
    ["secret.stripe-live-key", `t = "${PLANTED.STRIPE_KEY}"`],
    ["secret.private-key", PLANTED.PRIVATE_KEY_BLOCK],
    ["secret.anthropic-api-key", `k = "${["sk", "-ant-", "api03-", fakeChars(90, 5)].join("")}"`],
    ["secret.openai-api-key", `k = "${["sk", "-proj-", fakeChars(48, 9)].join("")}"`],
    ["secret.razorpay-key-secret", `razorpay_key_secret = "${fakeChars(24, 21)}"`],
    ["secret.google-api-key", `k = "${["AI", "za", fakeChars(35, 2)].join("")}"`],
  ])("detects %s", (rule, content) => {
    const f = scan(content);
    expect(f.map((x) => x.rule)).toContain(rule);
    expect(f.find((x) => x.rule === rule)!.severity).toBe("block");
  });

  it("only warns for Stripe test keys and Razorpay key ids", () => {
    const f = scan(`a = "${["sk", "_test_", fakeChars(24, 4)].join("")}"\nb = "${["rzp", "_live_", fakeChars(14, 8)].join("")}"`);
    expect(f.map((x) => `${x.severity}:${x.rule}`)).toEqual(["warn:secret.stripe-test-key", "warn:secret.razorpay-live-key-id"]);
  });

  it("reports AWS documentation examples as info", () => {
    const f = scan(`k = "${["AKIA", "IOSFODNN7", "EXAMPLE"].join("")}"`);
    expect(f[0]).toMatchObject({ rule: "secret.aws-access-key", severity: "info" });
  });

  it("generic high-entropy assignments warn; placeholders, hashes and env reads do not", () => {
    expect(scan(`const apiKey = "${PLANTED.HIGH_ENTROPY}";`).map((x) => x.rule)).toEqual(["secret.generic-high-entropy"]);
    expect(scan(`const apiKey = "your-api-key-goes-here-123";`)).toEqual([]);
    expect(scan(`const token = process.env.TOKEN ?? "";`)).toEqual([]);
    expect(scan(`"integrity": "sha512-${fakeChars(60, 1)}"`)).toEqual([]);
    expect(scan(`const name = "${PLANTED.HIGH_ENTROPY}";`)).toEqual([]); // not a credential-like name
  });

  it("redacts values in snippets", () => {
    const f = scan(`const k = "${PLANTED.STRIPE_KEY}";`)[0]!;
    expect(f.snippet).not.toContain(PLANTED.STRIPE_KEY);
    expect(f.snippet).toContain("sk_l");
    expect(redact("abcdefghijkl")).toBe("abcd********");
    expect(shannonEntropy("aaaa")).toBe(0);
  });

  it("knows which files are .env files", () => {
    expect(isDotenv(".env")).toBe(true);
    expect(isDotenv("config/.env.local")).toBe(true);
    expect(isDotenv(".env.example")).toBe(false);
  });

  it("blocks a .env packaged in an artifact and scans its values", () => {
    const f = scanSecrets(ctx([{ path: ".env", content: `API_KEY=${PLANTED.STRIPE_KEY}\n` }], undefined, { kind: "artifact" }));
    expect(f.map((x) => x.rule).sort()).toEqual(["secret.dotenv-packaged", "secret.stripe-live-key"]);
  });
});

describe("python network imports", () => {
  const run = (content: string) => scanStatic(ctx([{ path: "src/r.py", content }], undefined, { language: "python" })).map((f) => f.rule);
  it("allows httpx/requests imported for type annotations only", () => {
    expect(run("import httpx\n\ndef check(resp: httpx.Response) -> None:\n    raise httpx.HTTPError('x')\n")).toEqual([]);
    expect(run("from httpx import Response\n")).toEqual([]);
  });
  it("reports calls and client classes", () => {
    expect(run("import httpx\nhttpx.get('https://x')\n")).toEqual(["py.raw-network"]);
    expect(run("import requests as rq\nrq.Session()\n")).toEqual(["py.raw-network"]);
    expect(run("from httpx import AsyncClient\n")).toEqual(["py.raw-network"]);
    expect(run("import socket\n")).toEqual(["py.raw-network"]);
  });
});

describe("manifest review", () => {
  const base = (over: Partial<ManifestLike>): ManifestLike => ({ id: "x", version: "1.0.0", permissions: [], actions: [], ...over });
  const run = (m: ManifestLike, files: Array<{ path: string; content: string }> = []) =>
    scanManifest(ctx(files, m)).map((f) => `${f.severity}:${f.rule}`);

  it("rejects bare wildcards, schemes, ports and internal hosts", () => {
    const out = run(base({ permissions: ["internet.read"], actions: [action({ permissions: ["internet.read"], side_effects: "read", risk: "medium" })],
      network: { allow: ["*", "https://api.x.com", "api.x.com:8443", "localhost", "169.254.169.254", "svc.internal", "*.s3.amazonaws.com"] } }));
    expect(out).toEqual([
      "block:manifest.network-wildcard-all",
      "block:manifest.network-invalid-entry",
      "block:manifest.network-invalid-entry",
      "block:manifest.network-internal-host",
      "block:manifest.network-internal-host",
      "block:manifest.network-internal-host",
      "block:manifest.network-wildcard-shared",
    ]);
  });

  it("wildcards warn when the resource can write to the internet", () => {
    const m = base({ permissions: ["internet.write"], actions: [action({ permissions: ["internet.write"], side_effects: "external", risk: "high", requires_approval: true })],
      network: { allow: ["*.acme.com"] } });
    expect(run(m)).toContain("warn:manifest.network-wildcard");
  });

  it("requires an allowlist for internet permissions and a permission for an allowlist", () => {
    expect(run(base({ permissions: ["internet.read"], actions: [action({ permissions: ["internet.read"], side_effects: "read", risk: "medium" })] })))
      .toContain("block:manifest.internet-without-allowlist");
    expect(run(base({ network: { allow: ["api.x.com"] } }))).toContain("warn:manifest.allowlist-without-permission");
  });

  it("requires approval for high-risk writes even when the action understates its risk", () => {
    const m = base({ permissions: ["database.write"], actions: [action({ id: "wipe", permissions: ["database.write"], side_effects: "write", risk: "low" })] });
    expect(run(m)).toEqual(expect.arrayContaining(["block:manifest.approval-missing", "warn:manifest.risk-understated"]));
    const ok = base({ permissions: ["database.write"], actions: [action({ id: "wipe", permissions: ["database.write"], side_effects: "write", risk: "high", requires_approval: true })] });
    expect(run(ok)).not.toContain("block:manifest.approval-missing");
  });

  it("only recommends approval for internet.write (the generic API transport)", () => {
    const m = base({ permissions: ["internet.write"], network: { allow: ["api.x.com"] },
      actions: [action({ id: "post", permissions: ["internet.write"], side_effects: "external", risk: "medium" })] });
    expect(run(m)).toContain("warn:manifest.approval-recommended");
    expect(run(m)).not.toContain("block:manifest.approval-missing");
  });

  it("recommends approval for medium-risk external actions", () => {
    const m = base({ actions: [action({ side_effects: "external", risk: "medium" })] });
    expect(run(m)).toContain("warn:manifest.approval-recommended");
  });

  it("flags unknown and unused permissions", () => {
    const m = base({ permissions: ["crm.read", "files.delete"], actions: [action({ permissions: ["files.delete"] })] });
    expect(run(m)).toEqual(expect.arrayContaining(["block:manifest.unknown-permission", "warn:manifest.unused-permission"]));
  });

  it("checks secrets, auth and OAuth scopes", () => {
    const m = base({
      configuration: { required: [{ key: "client_secret", description: "x" }, { key: "account_id", description: "x" }] },
      auth: { type: "api_key" },
    });
    const out = run(m);
    expect(out.filter((x) => x.includes("secret-not-marked"))).toHaveLength(1);
    expect(out).toContain("warn:manifest.auth-without-secret");
    expect(run(base({ auth: { type: "oauth2", oauth2: { provider: "google", scopes: ["https://mail.google.com/"] } } }))).toContain("warn:manifest.oauth-broad-scope");
  });

  it("matches code against declared configuration and secrets", () => {
    const m = base({ configuration: { required: [{ key: "api_key", description: "k", secret: true }], optional: [{ key: "units", description: "u" }] } });
    const code = [
      'const a = ctx.secrets.require("api_key");',
      'const b = ctx.config.get("units", "metric");',
      'const c = ctx.config.get("api_key");',
      'const d = ctx.config.require("missing_key");',
    ].join("\n");
    expect(run(m, [{ path: "src/index.ts", content: code }])).toEqual(["warn:manifest.secret-read-as-config", "block:manifest.config-undeclared"]);
    const py = 'token = ctx.secrets.get("oauth_access_token")\nx = ctx.config["units"]\n';
    expect(run(base({ ...m, auth: { type: "oauth2", oauth2: { provider: "google", scopes: ["calendar.readonly"] } } }), [{ path: "src/r.py", content: py }])).toEqual([]);
  });

  it("matches wildcard hosts like the SDKs do", () => {
    expect(hostAllowed("a.b.example.com", ["*.example.com"])).toBe(true);
    expect(hostAllowed("example.com", ["*.example.com"])).toBe(false);
    expect(hostAllowed("API.Example.com", ["api.example.com"])).toBe(true);
    expect(hostAllowed("evilexample.com", ["*.example.com"])).toBe(false);
  });

  it("blocks when there is no manifest", () => {
    expect(scanManifest(ctx([], undefined)).map((f) => f.rule)).toEqual(["manifest.missing"]);
  });
});

describe("allowlist", () => {
  const f = (over: Record<string, unknown>) => ({ rule: "secret.generic-high-entropy", check: "secrets" as const, severity: "warn" as const, message: "m", fingerprint: "abc", file: "tests/a.ts", line: 2, ...over });

  it("requires a reason and a selector", () => {
    const a = parseAllowlist("allow:\n  - rule: x\n  - reason: no selector\n  - rule: ts.*\n    reason: ok here\n", "f");
    expect(a.entries).toHaveLength(1);
    expect(a.errors).toEqual(["f: allow[0] needs a reason", "f: allow[1] needs a fingerprint or a rule"]);
  });

  it("suppresses by fingerprint, by rule + path glob and inline, and keeps a record", () => {
    const a = parseAllowlist([
      "allow:",
      "  - fingerprint: fp1",
      "    reason: reviewed, not a key",
      "  - rule: secret.*",
      "    path: tests/**",
      "    reason: fake values in tests",
    ].join("\n"), ".tapaworker-security.yaml");
    const files = [{ path: "src/x.ts", isTest: false, content: "a\n// tapaworker-security: ignore ts.eval -- sandboxed math expression\neval(x)\n" }];
    const { kept, suppressed } = applyAllowlist([
      f({ fingerprint: "fp1", file: "src/y.ts" }),
      f({ file: "tests/deep/a.ts" }),
      f({ rule: "ts.eval", file: "src/x.ts", line: 3, severity: "block" }),
      f({ file: "src/z.ts", fingerprint: "zzz" }),
    ], a, files);
    expect(kept.map((k) => k.file)).toEqual(["src/z.ts"]);
    expect(suppressed.map((s) => s.suppressedBy.reason)).toEqual(["reviewed, not a key", "fake values in tests", "sandboxed math expression"]);
    expect(suppressed[2]!.suppressedBy.source).toBe("src/x.ts:2");
  });

  it("globs", () => {
    expect(globToRegExp("tests/**").test("tests/a/b.ts")).toBe(true);
    expect(globToRegExp("**/*.py").test("a.py")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
  });
});

describe("permission vocabulary", () => {
  it("matches spec/permissions.yaml", () => {
    const spec = parse(readFileSync(join(here, "..", "..", "..", "spec", "permissions.yaml"), "utf8")) as {
      permissions: Record<string, { risk: string; effect: string; implies: string[] }>;
    };
    const fromSpec = Object.fromEntries(Object.entries(spec.permissions).map(([k, v]) => [k, { risk: v.risk, effect: v.effect, implies: v.implies ?? [] }]));
    expect(PERMISSIONS).toEqual(fromSpec); // run `npm run sync-spec -w @tapaworker/security` if this fails
  });
});
