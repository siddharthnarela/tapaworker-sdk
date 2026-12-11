/**
 * Local checks `tapaworker publish` runs on an artifact before uploading it. They repeat the cheap part of what
 * the registry checks (spec/artifact.md "Verification by the registry", plus the rules of this registry
 * release), so a mistake is reported in a second instead of after an upload and a server-side validation run.
 * The registry runs every check again (and more) in its sandbox; passing here guarantees nothing.
 */
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { gunzipSync } from "node:zlib";
import { registrySupportedPermissions } from "@tapaworker/manifest";

export const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 250 * 1024 * 1024;
const MAX_FILES = 5000;
/** Runtimes the registry deploys in this release (AWS Lambda python3.12 and nodejs22.x). */
const SUPPORTED_RUNTIMES: Record<string, string[]> = { python: ["3.12"], typescript: ["22"] };
/** Platform tool names are `<id with - as _>__<action>`; the platform limits them to 64 characters. */
const MAX_TOOL_NAME = 64;

export interface PublishCheck {
  name: string;
  ok: boolean;
  code?: string;
  message: string;
  /** A passing check the registry will still refuse or that needs attention (shown, never blocks the upload). */
  warning?: boolean;
}

export interface ArtifactInfo {
  id: string;
  version: string;
  size: number;
  sha256: string;
  contentDigest: string | undefined;
  manifest: Record<string, unknown> | undefined;
  checks: PublishCheck[];
}

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

interface Member {
  path: string;
  type: string;
  data: Buffer;
}

function readMembers(tgz: Buffer): Member[] {
  const tar = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED_BYTES + 1024 * 1024 });
  const out: Member[] = [];
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (s: number, l: number) => h.subarray(s, s + l).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 12).trim() || "0", 8);
    const prefix = str(345, 155);
    const path = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const type = String.fromCharCode(h[156] ?? 48);
    out.push({ path, type: type === "\0" ? "0" : type, data: Buffer.from(tar.subarray(off + 512, off + 512 + size)) });
    off += 512 + Math.ceil(size / 512) * 512;
    if (out.length > MAX_FILES) break;
  }
  return out;
}

/** Inspect an artifact and run the local publish checks. Never throws for a bad artifact: failures are checks. */
/** The sections every published skill's instructions have (the platform's skill format). */
export const SKILL_SECTIONS = ["## When to use", "## Method", "## Hard rules", "## Output format", "## Examples"];

export function checkArtifact(file: string, bytes: Buffer): ArtifactInfo {
  const checks: PublishCheck[] = [];
  const add = (name: string, ok: boolean, message: string, code?: string) => checks.push({ name, ok, message, ...(code ? { code } : {}) });
  const info: ArtifactInfo = { id: "", version: "", size: bytes.length, sha256: sha256(bytes), contentDigest: undefined, manifest: undefined, checks };

  add("size", bytes.length > 0 && bytes.length <= MAX_ARTIFACT_BYTES, `${bytes.length} bytes (limit ${MAX_ARTIFACT_BYTES})`, bytes.length > MAX_ARTIFACT_BYTES ? "too_large" : undefined);

  let members: Member[];
  try {
    members = readMembers(bytes);
  } catch (err) {
    add("archive", false, `not a readable .tar.gz: ${(err as Error).message}`, "artifact_invalid");
    return info;
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  const lower = new Set<string>();
  let unpacked = 0;
  for (const m of members) {
    unpacked += m.data.length;
    if (m.path.startsWith("/") || m.path.includes("\\") || m.path.split("/").some((p) => p === ".." || p === "." || p === "")) problems.push(`unsafe path ${JSON.stringify(m.path)}`);
    if (m.type !== "0" && m.type !== "5") problems.push(`${m.path} is not a regular file (type ${m.type})`);
    if (seen.has(m.path)) problems.push(`duplicate member ${m.path}`);
    if (lower.has(m.path.toLowerCase()) && !seen.has(m.path)) problems.push(`case collision on ${m.path}`);
    seen.add(m.path);
    lower.add(m.path.toLowerCase());
  }
  if (members.length > MAX_FILES) problems.push(`more than ${MAX_FILES} files`);
  if (unpacked > MAX_UNPACKED_BYTES) problems.push(`unpacks to more than ${MAX_UNPACKED_BYTES} bytes`);
  add("archive", problems.length === 0, problems.length ? problems.slice(0, 3).join("; ") : `${members.length} files`, problems.length ? "artifact_invalid" : undefined);
  const files = new Map(members.filter((m) => m.type === "0").map((m) => [m.path, m.data]));

  // manifest.json
  const manifestRaw = files.get("manifest.json");
  let manifest: Record<string, unknown> | undefined;
  try {
    manifest = manifestRaw ? (JSON.parse(manifestRaw.toString("utf8")) as Record<string, unknown>) : undefined;
  } catch {
    manifest = undefined;
  }
  add("manifest.json", Boolean(manifest), manifest ? "present" : "missing or not JSON (build it with `tapaworker package`)", manifest ? undefined : "artifact_invalid");
  if (!manifest) return info;
  info.manifest = manifest;
  info.id = String(manifest.id ?? "");
  info.version = String(manifest.version ?? "");
  const expectedName = `${info.id}-${info.version}.tapaworker.tgz`;
  add("file name", basename(file) === expectedName, basename(file) === expectedName ? expectedName : `expected ${expectedName}, got ${basename(file)}`, basename(file) === expectedName ? undefined : "artifact_name_mismatch");
  add("no signature.json", !files.has("signature.json"), files.has("signature.json") ? "signature.json is added by the platform; builds must not include it" : "ok", files.has("signature.json") ? "artifact_invalid" : undefined);

  // checksums + content digest
  const sums = files.get("checksums.sha256")?.toString("utf8");
  if (!sums) add("checksums", false, "checksums.sha256 is missing", "checksum_mismatch");
  else {
    const bad: string[] = [];
    const listed = new Map<string, string>();
    for (const line of sums.split("\n").filter(Boolean)) {
      const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
      if (!m) {
        bad.push(`bad line ${JSON.stringify(line.slice(0, 40))}`);
        continue;
      }
      listed.set(m[2]!, m[1]!);
    }
    for (const [p, data] of files) {
      if (p === "checksums.sha256" || p === "signature.json") continue;
      const want = listed.get(p);
      if (!want) bad.push(`${p} is not listed`);
      else if (want !== sha256(data)) bad.push(`${p} does not match`);
    }
    for (const p of listed.keys()) if (!files.has(p)) bad.push(`${p} is listed but missing`);
    add("checksums", bad.length === 0, bad.length ? bad.slice(0, 3).join("; ") : `${listed.size} files match`, bad.length ? "checksum_mismatch" : undefined);
    const byPath = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
    const lines = [...listed.entries()].filter(([p]) => p !== "manifest.json").sort(([a], [b]) => byPath(a, b)).map(([p, h]) => `${h}  ${p}`);
    const digest = "sha256:" + sha256(lines.join("\n") + "\n");
    const declared = (manifest.artifact as { content_digest?: string } | undefined)?.content_digest;
    info.contentDigest = declared;
    add("content digest", declared === digest, declared === digest ? digest : `manifest says ${String(declared)}, computed ${digest}`, declared === digest ? undefined : "content_digest_mismatch");
  }

  // test report
  let result: string | undefined;
  try {
    result = (JSON.parse(files.get("test-results.json")?.toString("utf8") ?? "null") as { result?: string } | null)?.result;
  } catch {
    result = undefined;
  }
  add("test report", result === "READY_FOR_REVIEW", result ? `test-results.json says ${result}` : "test-results.json is missing", result === "READY_FOR_REVIEW" ? undefined : "not_ready");

  // Rules of this registry release.
  const runtime = manifest.runtime as { language?: string; version?: string } | undefined;
  const contentSkill = !runtime && manifest.type === "skill" && !((manifest.actions as unknown[] | undefined) ?? []).length;
  const evalCount = ((manifest.evals as unknown[] | undefined) ?? []).length;
  if (contentSkill) {
    const inst = String(manifest.instructions ?? "SKILL.md").split("/").pop() ?? "SKILL.md";
    const text = files.get(`docs/${inst}`)?.toString("utf8") ?? "";
    const missing = SKILL_SECTIONS.filter((h) => !text.includes(h));
    add("skill sections", missing.length === 0, missing.length ? `${inst} is missing ${missing.join(", ")}` : `${inst} has every section`, missing.length ? "skill_sections_missing" : undefined);
  }
  const policyOrRole = !runtime && (manifest.type === "policy" || manifest.type === "role" || manifest.type === "worker");
  if (!runtime && manifest.type === "worker") {
    // a packaged Worker's bundled skills: each instructions file in docs/, with the platform's sections
    const skills = ((manifest.worker as { skills?: Array<{ id?: string; instructions?: string }> } | undefined)?.skills) ?? [];
    for (const sk of skills) {
      const inst = String(sk.instructions ?? "");
      const text = files.get(`docs/${inst}`)?.toString("utf8");
      const missing = text === undefined ? ["the file"] : SKILL_SECTIONS.filter((h) => !text.includes(h));
      add(`bundled skill ${String(sk.id)}`, missing.length === 0, missing.length ? `docs/${inst} is missing ${missing.join(", ")}` : `docs/${inst} has every section`, missing.length ? "skill_sections_missing" : undefined);
    }
  }
  if (contentSkill || policyOrRole) add("evals", evalCount >= 3, evalCount >= 3 ? `${evalCount} quality tests (the platform runs them before review)` : `a content-only ${String(manifest.type)} needs at least 3 evals (it has ${evalCount})`, evalCount >= 3 ? undefined : "evals_required");
  else if (!runtime && manifest.type === "voice") add("voice", true, "a voice: the platform checks it and reads its samples aloud before review");
  else if (!runtime) add("runtime", false, "only content-only skills, policies, roles, voices and packaged Workers can be published without a runtime", "runtime_not_supported");
  else {
    const ok = (SUPPORTED_RUNTIMES[runtime.language ?? ""] ?? []).includes(String(runtime.version));
    add("runtime", ok, ok ? `${runtime.language} ${runtime.version}` : `${runtime.language} ${runtime.version} is not supported; the registry runs Python 3.12 and Node.js 22`, ok ? undefined : "runtime_not_supported");
  }
  const perms = (manifest.permissions as string[] | undefined) ?? [];
  const supported = new Set(registrySupportedPermissions());
  const unsupported = perms.filter((p) => !supported.has(p));
  add(
    "permissions",
    unsupported.length === 0,
    unsupported.length
      ? `${unsupported.join(", ")}: not supported by the registry yet (supported: ${[...supported].join(", ")})`
      : perms.length
        ? perms.join(", ")
        : "none",
    unsupported.length ? "permission_not_supported_yet" : undefined,
  );
  const deps = ((manifest.dependencies as { resources?: unknown[] } | undefined)?.resources ?? []) as Array<{ id?: unknown; version?: unknown }>;
  const badDeps = deps.filter((d) => typeof d?.id !== "string" || typeof d?.version !== "string" || d.id === info.id);
  const dupDeps = deps.map((d) => d?.id).filter((id, i, all) => all.indexOf(id) !== i);
  add(
    "resource dependencies",
    badDeps.length === 0 && dupDeps.length === 0,
    badDeps.length
      ? `${badDeps.map((d) => String(d?.id)).join(", ")}: each dependency needs an id other than this resource's and a version range such as "^1.2.0"`
      : dupDeps.length
        ? `${String(dupDeps[0])} is listed twice`
        : deps.length
          ? deps.map((d) => `${String(d.id)}@${String(d.version)}`).join(", ") + " (installed with this resource, after the workspace Owner approves)"
          : "none",
    badDeps.length || dupDeps.length ? "dependency_invalid" : undefined,
  );
  // Workflows: the platform runs steps one after another, without branches or retries.
  const steps = (manifest.steps as Array<{ id?: string; when?: unknown; on_error?: unknown }> | undefined) ?? [];
  const branching = steps.filter((st) => st.when !== undefined).map((st) => st.id);
  const retrying = steps.filter((st) => st.on_error === "retry").map((st) => st.id);
  if (branching.length) {
    checks.push({ name: "workflow when", ok: true, warning: true, code: "workflow_branch_not_supported", message: `step(s) ${branching.join(", ")} use when; the registry will refuse this version (no branches in this release)` });
  }
  if (retrying.length) {
    checks.push({ name: "workflow retry", ok: true, warning: true, code: "workflow_retry_not_supported", message: `step(s) ${retrying.join(", ")} use on_error: retry; the registry will refuse this version (use fail or continue)` });
  }
  const actions = (manifest.actions as Array<{ id?: string }> | undefined) ?? [];
  const long = actions.map((a) => `${info.id.replace(/-/g, "_")}__${a.id ?? ""}`).filter((n) => n.length > MAX_TOOL_NAME);
  add("tool names", long.length === 0, long.length ? `${long[0]} is longer than ${MAX_TOOL_NAME} characters; shorten the id or action id` : `${actions.length} actions`, long.length ? "tool_name_too_long" : undefined);
  return info;
}
