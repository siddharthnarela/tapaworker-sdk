import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { ALLOWLIST_FILE, applyAllowlist, loadAllowlist, parseAllowlist, type Allowlist } from "./allowlist.js";
import { scanDependencies } from "./checks/deps.js";
import { configEntries, scanManifest } from "./checks/manifest.js";
import { scanSecrets } from "./checks/secrets.js";
import { scanStatic } from "./checks/static.js";
import { finding } from "./finding.js";
import { collectProjectFiles, isTestPath, isTextBuffer } from "./files.js";
import { readTgz, safeEntryPath } from "./tar.js";
import { VERSION } from "./version.js";
import type {
  CheckId, CheckResult, Finding, Language, ManifestLike, ScanContext, ScanOptions, SecurityReport, SourceFile,
} from "./types.js";

export const MANIFEST_FILES = ["tapaworker.resource.yaml", "tapaworker.resource.yml"];
const ALL_CHECKS: CheckId[] = ["secrets", "static", "manifest", "dependencies"];
/** Members allowed at the artifact root (spec/artifact.md). */
const ARTIFACT_ROOT_FILES = new Set(["manifest.json", "tapaworker.resource.yaml", "test-results.json", "sbom.json", "provenance.json", "checksums.sha256", "signature.json"]);
const ARTIFACT_ROOT_DIRS = ["code/", "schemas/", "docs/"];

/** Does a .gitignore in `root` or up to 4 parents ignore `.env`? */
async function dotenvIgnored(root: string): Promise<boolean> {
  let dir = root;
  for (let i = 0; i < 5; i++) {
    try {
      const text = await readFile(join(dir, ".gitignore"), "utf8");
      if (text.split(/\r?\n/).some((l) => /^\/?(\.env|\.env\*|\.env\.\*|\*\.env|\.env\/?)$/.test(l.trim()))) return true;
    } catch {
      // no .gitignore here
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return false;
}

function detectLanguage(manifest: ManifestLike | undefined, files: SourceFile[], forced?: Language): Language | undefined {
  if (forced) return forced;
  const l = manifest?.runtime?.language;
  if (l === "typescript" || l === "python") return l;
  if (files.some((f) => f.path === "package.json")) return "typescript";
  if (files.some((f) => /(^|\/)(pyproject\.toml|requirements\.txt)$/.test(f.path) || f.path.endsWith(".py"))) return "python";
  return undefined;
}

function buildContext(base: Omit<ScanContext, "declaredConfig" | "networkAllow" | "language" | "dotenvIgnored">, forced?: Language, ignored = false): ScanContext {
  const allowRaw = base.manifest?.network?.allow;
  const networkAllow = Array.isArray(allowRaw) ? allowRaw.filter((x): x is string => typeof x === "string") : [];
  const declaredConfig = new Set(configEntries(base.manifest).map((e) => e.key));
  return { ...base, language: detectLanguage(base.manifest, base.files, forced), declaredConfig, networkAllow, dotenvIgnored: ignored };
}

async function runChecks(ctx: ScanContext, opts: ScanOptions, extra: { results: CheckResult[]; findings: Finding[] }, allow: Allowlist | undefined): Promise<SecurityReport> {
  const wanted = new Set(opts.checks ?? ALL_CHECKS);
  const results: CheckResult[] = [...extra.results];
  const findings: Finding[] = [...extra.findings];

  const sync: Array<[CheckId, (c: ScanContext) => Finding[], string]> = [
    ["secrets", scanSecrets, `${ctx.files.length} files`],
    ["static", scanStatic, `${ctx.files.filter((f) => !f.isTest && !f.bundled && /\.(py|[cm]?[jt]sx?)$/.test(f.path)).length} source files (tests excluded)`],
    ["manifest", scanManifest, ctx.manifestFile ?? "no manifest"],
  ];
  for (const [id, fn, note] of sync) {
    if (!wanted.has(id)) { results.push({ id, status: "skipped", note: "skipped: not requested" }); continue; }
    try {
      findings.push(...fn(ctx));
      results.push({ id, status: "ran", note });
    } catch (e) {
      results.push({ id, status: "error", note: `internal error: ${(e as Error).message}` });
    }
  }
  if (wanted.has("dependencies")) {
    const d = await scanDependencies(ctx, opts.exec, opts.offline);
    results.push(...d.results);
    findings.push(...d.findings);
  } else {
    results.push({ id: "dependencies", status: "skipped", note: "skipped: not requested" });
  }

  if (allow?.errors.length) {
    for (const err of allow.errors) {
      findings.push(finding({ rule: "allowlist.invalid", check: "secrets", severity: "warn", message: err,
        remediation: "Fix the entry; invalid entries are ignored.", file: ALLOWLIST_FILE, matched: err }));
    }
  }
  const { kept, suppressed } = applyAllowlist(findings, allow, ctx.files);
  const order = { block: 0, warn: 1, info: 2 } as const;
  kept.sort((a, b) => order[a.severity] - order[b.severity] || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));
  const count = (s: string) => kept.filter((f) => f.severity === s).length;
  // A check that was explicitly not requested does not make the report incomplete.
  const complete = results.every((r) => r.status === "ran" || r.note === "skipped: not requested");
  const block = count("block");
  return {
    schema: "tapaworker.security-report/1",
    tool: { name: "@tapaworker/security", version: VERSION },
    generatedAt: new Date().toISOString(),
    target: {
      kind: ctx.kind,
      path: ctx.root,
      ...(ctx.language ? { language: ctx.language } : {}),
      ...(typeof ctx.manifest?.id === "string" ? { resourceId: ctx.manifest.id } : {}),
      ...(typeof ctx.manifest?.version === "string" ? { resourceVersion: ctx.manifest.version } : {}),
    },
    summary: {
      passed: block === 0 && (!opts.strict || complete),
      complete,
      block,
      warn: count("warn"),
      info: count("info"),
      suppressed: suppressed.length,
      filesScanned: ctx.files.length,
    },
    checks: results,
    findings: kept,
    suppressed,
  };
}

/** Scan a resource project directory (the folder holding tapaworker.resource.yaml). */
export async function scanProject(dir: string, opts: ScanOptions = {}): Promise<SecurityReport> {
  const root = resolve(dir);
  const files = await collectProjectFiles(root);
  let manifest: ManifestLike | undefined;
  let manifestFile: string | undefined;
  let manifestText: string | undefined;
  const extra: Finding[] = [];
  for (const name of MANIFEST_FILES) {
    const f = files.find((x) => x.path === name);
    if (!f) continue;
    manifestFile = name;
    manifestText = f.content;
    try {
      const doc = parseYaml(f.content) as unknown;
      if (doc && typeof doc === "object" && !Array.isArray(doc)) manifest = doc as ManifestLike;
      else throw new Error("not a mapping");
    } catch (e) {
      extra.push(finding({ rule: "manifest.unparseable", check: "manifest", severity: "block",
        message: `${name} could not be parsed: ${(e as Error).message.split("\n")[0]}`,
        remediation: "Run `tapaworker validate` and fix the YAML.", file: name, matched: name }));
    }
    break;
  }
  const allowPath = opts.allowlistFile ? resolve(opts.allowlistFile) : join(root, ALLOWLIST_FILE);
  const allow = await loadAllowlist(allowPath);
  if (opts.allowlistFile && !allow) throw new Error(`allowlist file not found: ${opts.allowlistFile}`);
  const ignored = files.some((f) => /(^|\/)\.env(\.[\w-]+)?$/.test(f.path)) ? await dotenvIgnored(root) : true;
  const ctx = buildContext({ root, kind: "project", files, manifest, manifestFile, manifestText }, opts.language, ignored);
  const report = await runChecks(ctx, opts, { results: [], findings: extra }, allow);
  // When the manifest could not be parsed, scanManifest reports "missing"; drop that duplicate.
  if (extra.length) report.findings = report.findings.filter((f) => f.rule !== "manifest.missing");
  return recount(report, opts);
}

function recount(r: SecurityReport, opts: ScanOptions): SecurityReport {
  const c = (s: string) => r.findings.filter((f) => f.severity === s).length;
  r.summary.block = c("block");
  r.summary.warn = c("warn");
  r.summary.info = c("info");
  r.summary.passed = r.summary.block === 0 && (!opts.strict || r.summary.complete);
  return r;
}

/** Scan a packaged artifact (`dist/<id>-<version>.tapaworker.tgz`) without extracting it to disk. */
export async function scanArtifact(tgzPath: string, opts: ScanOptions = {}): Promise<SecurityReport> {
  const abs = resolve(tgzPath);
  const entries = readTgz(await readFile(abs));
  const findings: Finding[] = [];
  const art = (rule: string, severity: "block" | "warn" | "info", message: string, remediation: string, matched: string, file?: string) =>
    findings.push(finding({ rule, check: "artifact", severity, message, remediation, matched, ...(file ? { file } : {}) }));

  // The artifact root is the directory holding manifest.json (usually the archive root).
  const manifestEntry = entries
    .filter((e) => e.type === "file" && /(^|\/)manifest\.json$/.test(e.path) && !/(^|\/)code\//.test(e.path))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0];
  const prefix = manifestEntry ? manifestEntry.path.replace(/manifest\.json$/, "").replace(/^\.\//, "") : "";

  const files: SourceFile[] = [];
  const digests = new Map<string, string>();
  for (const e of entries) {
    const safe = safeEntryPath(e.path);
    if (!safe) {
      art("artifact.unsafe-path", "block", `Archive entry \`${e.path}\` is absolute or escapes the archive root`, "Rebuild the artifact with `tapaworker package`.", e.path, e.path);
      continue;
    }
    if (e.type === "symlink" || e.type === "other") {
      art("artifact.special-entry", "block", `Archive entry \`${safe}\` is a ${e.type === "symlink" ? `symlink to ${e.linkName}` : "special file"}`, "Artifacts may only contain regular files and directories.", safe, safe);
      continue;
    }
    if (e.type !== "file" || !safe.startsWith(prefix)) continue;
    const rel = safe.slice(prefix.length);
    digests.set(rel, createHash("sha256").update(e.data).digest("hex"));
    if (rel.startsWith("code/")) {
      const codePath = rel.slice("code/".length);
      if (isTextBuffer(e.data) && e.data.length <= 4 * 1024 * 1024) {
        const bundled = /^(index\.mjs(\.map)?|vendor\/.*|wheels\/.*)$/.test(codePath);
        files.push({ path: codePath, content: e.data.toString("utf8"), isTest: isTestPath(codePath), ...(bundled ? { bundled } : {}) });
      }
    } else if (rel === "signature.json") {
      art("artifact.signature-present", "warn", "signature.json is reserved for the platform; a build must not include it",
        "Rebuild with `tapaworker package`. Only a published artifact downloaded from the registry carries a signature.", rel, rel);
    } else if (!ARTIFACT_ROOT_FILES.has(rel) && !ARTIFACT_ROOT_DIRS.some((d) => rel.startsWith(d))) {
      art("artifact.unexpected-file", "warn", `Unexpected file \`${rel}\` at the artifact root`, "spec/artifact.md lists the allowed members: manifest.json, tapaworker.resource.yaml, schemas/, docs/, code/, test-results.json, sbom.json, provenance.json, checksums.sha256.", rel, rel);
    }
  }

  let manifest: ManifestLike | undefined;
  let manifestText: string | undefined;
  if (!manifestEntry) {
    art("artifact.no-manifest", "block", "The artifact has no manifest.json", "Rebuild the artifact with `tapaworker package`.", "manifest.json");
  } else {
    manifestText = manifestEntry.data.toString("utf8");
    try {
      manifest = JSON.parse(manifestText) as ManifestLike;
    } catch (e) {
      art("artifact.bad-manifest", "block", `manifest.json is not valid JSON: ${(e as Error).message}`, "Rebuild the artifact.", "manifest.json", "manifest.json");
    }
    // Scan manifest.json text for secrets too (examples, defaults).
    files.push({ path: "@artifact/manifest.json", content: manifestText, isTest: false });
  }

  // checksums.sha256: "<sha256>  <path>" lines covering every other file.
  const sums = digests.has("checksums.sha256") ? entries.find((e) => safeEntryPath(e.path) === `${prefix}checksums.sha256`) : undefined;
  let integrity: CheckResult;
  if (!sums) {
    art("artifact.no-checksums", "warn", "The artifact has no checksums.sha256, so its contents cannot be verified", "Rebuild the artifact with `tapaworker package`.", "checksums");
    integrity = { id: "artifact", status: "ran", note: "no checksums.sha256 to verify" };
  } else {
    const listed = new Map<string, string>();
    for (const line of sums.data.toString("utf8").split("\n")) {
      const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
      if (m) listed.set(m[2]!.replace(/^\.\//, ""), m[1]!.toLowerCase());
    }
    let checked = 0;
    for (const [p, want] of listed) {
      const got = digests.get(p);
      if (!got) art("artifact.checksum-missing-file", "block", `checksums.sha256 lists \`${p}\` but the archive does not contain it`, "Rebuild the artifact.", p, p);
      else if (got !== want) art("artifact.checksum-mismatch", "block", `\`${p}\` does not match its checksum: the artifact was modified after packaging`, "Rebuild the artifact and do not edit it afterwards.", p, p);
      else checked++;
    }
    for (const p of digests.keys()) {
      if (p !== "checksums.sha256" && p !== "signature.json" && !listed.has(p)) {
        art("artifact.checksum-unlisted", "block", `\`${p}\` is in the archive but not in checksums.sha256`, "Rebuild the artifact.", p, p);
      }
    }
    // content_digest = sha256 of the sorted checksum lines, excluding manifest.json, checksums.sha256, signature.json.
    const declaredDigest = (manifest as { artifact?: { content_digest?: unknown } } | undefined)?.artifact?.content_digest;
    let digestNote = "no content_digest in manifest.json";
    if (typeof declaredDigest === "string") {
      const lines = [...listed.entries()]
        .filter(([p]) => !["manifest.json", "checksums.sha256", "signature.json"].includes(p))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([p, h]) => `${h}  ${p}`);
      const actual = `sha256:${createHash("sha256").update(`${lines.join("\n")}\n`).digest("hex")}`;
      if (actual !== declaredDigest) {
        art("artifact.content-digest-mismatch", "block", `manifest.json artifact.content_digest (${declaredDigest.slice(0, 20)}...) does not match the checksums (${actual.slice(0, 20)}...)`,
          "Rebuild the artifact.", "content_digest", "manifest.json");
        digestNote = "content_digest MISMATCH";
      } else digestNote = "content_digest ok";
    } else {
      art("artifact.no-content-digest", "warn", "manifest.json has no artifact.content_digest", "Rebuild the artifact with `tapaworker package`.", "content_digest", "manifest.json");
    }
    integrity = { id: "artifact", status: "ran", note: `verified ${checked} of ${listed.size} checksums; ${digestNote}` };
  }

  const ctx = buildContext({ root: abs, kind: "artifact", files, manifest, manifestFile: "manifest.json", manifestText }, opts.language);
  // An artifact's allowlist travels inside code/ so reviewers see the same suppressions.
  const allowFile = files.find((f) => f.path === ALLOWLIST_FILE);
  const allow = allowFile ? parseAllowlist(allowFile.content, `code/${ALLOWLIST_FILE}`) : undefined;
  const report = await runChecks(ctx, opts, { results: [integrity], findings }, allow);
  report.target.path = abs;
  return report;
}

/** Scan a project directory or a `.tgz` artifact, chosen by what the path is. */
export async function scan(path: string, opts: ScanOptions = {}): Promise<SecurityReport> {
  const st = await stat(path);
  if (st.isDirectory()) return scanProject(path, opts);
  if (/\.(tgz|tar\.gz)$/.test(basename(path))) return scanArtifact(path, opts);
  throw new Error(`${path} is neither a project directory nor a .tapaworker.tgz artifact`);
}
