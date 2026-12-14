/**
 * `tapaworker build` and `tapaworker package`: produce dist/<id>-<version>.tapaworker.tgz (spec/artifact.md).
 *
 * build   -> .tapaworker/build/artifact/ (code bundle, manifest, schemas, docs, SBOM, provenance)
 * package -> build + the standard test report + checksums + content digest + the deterministic .tgz
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, lstatSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { generateDocs, specVersion, type ResolvedManifest } from "@tapaworker/manifest";
import { callRunner, findPython, type TestReport } from "@tapaworker/testing";
import { bundle } from "./bundle.js";
import { cliVersion, localPythonSdk } from "./paths.js";
import { requireValidProject } from "./project.js";
import { WORK_DIR } from "./runtime.js";
import { buildSbom, npmComponentsFromMetafile, pypiComponentsFromVendor, type SbomComponent } from "./sbom.js";
import { createTarGz, type TarEntry } from "./tar.js";
import { runTestSuite } from "./test-suite.js";
import { CliError } from "./ui.js";

export interface BuildOptions {
  project?: string;
  onProgress?: (message: string) => void;
  /** Python: install dependencies for this machine instead of the Lambda platform (manylinux). */
  hostPlatform?: boolean;
  /** Python: Lambda CPU architecture for vendored wheels. */
  arch?: "x86_64" | "arm64";
}

export interface BuildResult {
  projectDir: string;
  stagingDir: string;
  manifest: ResolvedManifest;
  language: "typescript" | "python" | "none";
  sdk: TestReport["sdk"] | undefined;
}

export interface PackageOptions extends BuildOptions {
  skipTests?: boolean;
  offline?: boolean;
  /** Write the artifact even when the test report says NOT_READY (the registry will reject it). */
  allowNotReady?: boolean;
  outDir?: string;
}

export interface PackageResult extends BuildResult {
  artifactPath: string;
  contentDigest: string;
  report: TestReport;
  files: Array<{ path: string; size: number; sha256: string }>;
}

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** SOURCE_DATE_EPOCH (seconds) if set: used for every timestamp so builds are byte-identical. */
export function sourceDateEpoch(): number | undefined {
  const raw = process.env.SOURCE_DATE_EPOCH;
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new CliError(`SOURCE_DATE_EPOCH must be a non-negative integer (got "${raw}")`);
  return n;
}
const isoAt = (seconds: number | undefined) => new Date(seconds === undefined ? Date.now() : seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

function git(projectDir: string, args: string[]): string | undefined {
  const r = spawnSync("git", args, { cwd: projectDir, encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

function stripCredentials(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return url.replace(/\/\/[^@/]+@/, "//");
  }
}

function copyTree(src: string, dest: string, skip = /(^|[\\/])(__pycache__|\.pytest_cache|\.mypy_cache|node_modules|\.venv|\.tapaworker)([\\/]|$)|\.pyc$/): void {
  cpSync(src, dest, {
    recursive: true,
    dereference: false,
    filter: (p) => {
      if (skip.test(relative(src, p))) return false;
      if (lstatSync(p).isSymbolicLink()) throw new CliError(`${relative(src, p)} is a symlink; artifacts cannot contain symlinks`);
      return true;
    },
  });
}

function run(cmd: string, args: string[], cwd: string, what: string): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PYTHONDONTWRITEBYTECODE: "1" } });
  if (r.error) throw new CliError(`${what}: cannot start ${cmd} (${r.error.message})`);
  if (r.status !== 0) {
    const tail = `${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-8).join("\n");
    throw new CliError(`${what} failed:\n${tail}`, { code: "build_failed" });
  }
  return r.stdout;
}

interface PipTool {
  kind: "pip" | "uv";
  install(args: string[]): string[];
  command: string;
  wheel(src: string, outDir: string): { command: string; args: string[] };
}

/** `python -m pip`, or `uv pip` when the environment has no pip (uv-created venvs). */
function pipTool(python: string, projectDir: string): PipTool {
  const probe = spawnSync(python, ["-m", "pip", "--version"], { cwd: projectDir, encoding: "utf8", windowsHide: true });
  if (probe.status === 0) {
    return {
      kind: "pip",
      command: python,
      install: (args) => ["-m", "pip", "install", "--quiet", "--no-compile", ...args],
      wheel: (src, outDir) => ({ command: python, args: ["-m", "pip", "wheel", "--quiet", "--no-deps", "-w", outDir, src] }),
    };
  }
  const uv = process.env.TAPAWORKER_UV ?? "uv";
  if (spawnSync(uv, ["--version"], { encoding: "utf8", windowsHide: true }).status === 0) {
    return {
      kind: "uv",
      command: uv,
      install: (args) => ["pip", "install", "--quiet", "--python", python, ...args],
      wheel: (src, outDir) => ({ command: uv, args: ["build", "--quiet", "--wheel", "--out-dir", outDir, src] }),
    };
  }
  throw new CliError(`${python} has no pip, and uv is not installed`, { hint: `Run ${python} -m ensurepip, or install uv.` });
}

/** Vendor Python dependencies into code/vendor with pip/uv --target (Lambda platform wheels by default). */
function vendorPython(projectDir: string, manifest: ResolvedManifest, codeDir: string, opts: BuildOptions): { pythonVersion: string } {
  const python = findPython(projectDir);
  const pythonVersion = run(python, ["-c", "import platform; print(platform.python_version())"], projectDir, "Detecting Python").trim();
  const depFile = manifest.dependencies?.file ?? (existsSync(join(projectDir, "requirements.txt")) ? "requirements.txt" : undefined);
  const vendor = join(codeDir, "vendor");
  mkdirSync(vendor, { recursive: true });
  let deps: string[];
  if (depFile === "requirements.txt") deps = ["-r", join(projectDir, "requirements.txt")];
  else if (depFile === "pyproject.toml") {
    const req = run(python, ["-c", PYPROJECT_DEPS], projectDir, "Reading pyproject.toml dependencies").trim();
    deps = req ? req.split("\n") : [];
  } else deps = [];
  if (deps.length === 0) return { pythonVersion };

  const pip = pipTool(python, projectDir);
  const args = ["--target", vendor, "--upgrade"];
  // In a source checkout the SDK is not on PyPI yet: build a wheel of it and let pip find it locally.
  const localSdk = localPythonSdk();
  if (localSdk) {
    const wheelhouse = join(projectDir, WORK_DIR, "wheelhouse");
    rmSync(wheelhouse, { recursive: true, force: true });
    const w = pip.wheel(localSdk, wheelhouse);
    run(w.command, w.args, projectDir, "Building the local tapaworker SDK wheel");
    args.push("--find-links", wheelhouse);
  }
  if (!opts.hostPlatform) {
    const pyVersion = manifest.runtime?.version ?? "3.12";
    if (pip.kind === "pip") {
      args.push("--platform", opts.arch === "arm64" ? "manylinux2014_aarch64" : "manylinux2014_x86_64", "--implementation", "cp", "--python-version", pyVersion, "--only-binary=:all:");
    } else {
      args.push("--python-platform", opts.arch === "arm64" ? "aarch64-manylinux2014" : "x86_64-manylinux2014", "--python-version", pyVersion, "--only-binary", ":all:");
    }
  }
  run(pip.command, pip.install([...args, ...deps]), projectDir, "Installing Python dependencies into code/vendor");
  // Drop caches, compiled files and installer metadata that varies between machines, so the tree is reproducible.
  for (const entry of walk(vendor)) {
    if (entry.endsWith(".pyc") || entry.includes(`${sep}__pycache__${sep}`) || /\.dist-info[\\/](INSTALLER|REQUESTED|direct_url\.json)$/.test(entry)) {
      rmSync(entry, { force: true });
    }
  }
  for (const d of readdirSync(vendor)) if (d === "bin" || d === "__pycache__" || d === ".lock") rmSync(join(vendor, d), { recursive: true, force: true });
  return { pythonVersion };
}

const PYPROJECT_DEPS = `
import sys
try:
    import tomllib
except ImportError:
    sys.exit(0)
with open("pyproject.toml", "rb") as f:
    data = tomllib.load(f)
for d in data.get("project", {}).get("dependencies", []):
    print(d)
`;

function walk(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new CliError(`${full} is a symlink; artifacts cannot contain symlinks`);
    if (st.isDirectory()) out.push(...walk(full));
    else if (st.isFile()) out.push(full);
  }
  return out;
}

export async function buildProject(opts: BuildOptions = {}): Promise<BuildResult> {
  const progress = opts.onProgress ?? (() => undefined);
  const project = requireValidProject(opts.project);
  const m = project.resolved;
  const dir = project.dir;
  const stage = join(dir, WORK_DIR, "build", "artifact");
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  const language = (m.runtime?.language ?? "none") as BuildResult["language"];
  let components: SbomComponent[] = [];
  let languageVersion = process.versions.node;

  // code/
  const codeDir = join(stage, "code");
  if (language === "typescript") {
    progress("Bundling with esbuild");
    const meta = await bundle({ projectDir: dir, entry: m.runtime!.entry, outfile: join(codeDir, "index.mjs"), nodeVersion: m.runtime!.version, sourcemap: "external", minify: true });
    components = npmComponentsFromMetafile(meta, dir);
  } else if (language === "python") {
    progress("Copying Python sources");
    const top = m.runtime!.entry.split("/")[0] as string;
    const srcTop = join(dir, top);
    if (statSync(srcTop).isDirectory()) copyTree(srcTop, join(codeDir, top));
    else cpSync(srcTop, join(codeDir, top));
    progress(opts.hostPlatform ? "Installing dependencies (host platform)" : "Installing dependencies for the Lambda platform");
    languageVersion = vendorPython(dir, m, codeDir, opts).pythonVersion;
    components = pypiComponentsFromVendor(join(codeDir, "vendor"));
  }

  // Resolved manifest from the SDK (describe/1), which also checks handler registration.
  progress("Describing the resource");
  let resolved: Record<string, unknown> = m as unknown as Record<string, unknown>;
  let sdk: TestReport["sdk"] | undefined;
  if (language !== "none") {
    const target =
      language === "typescript"
        ? { projectDir: dir, language: "typescript" as const, bundle: join(codeDir, "index.mjs") }
        : { projectDir: dir, language: "python" as const };
    const d = await callRunner(target, { protocol: "tapaworker.describe/1" });
    if (!d.response || d.response.status !== "ok") {
      const err = (d.response?.error ?? {}) as { message?: string };
      throw new CliError(`The runner could not describe the resource: ${err.message ?? d.protocolError ?? "no response"}`, {
        hint: "Run `tapaworker test` to see what is wrong.",
      });
    }
    resolved = d.response.manifest as Record<string, unknown>;
    sdk = d.response.sdk as TestReport["sdk"];
  }

  // Source manifest, schemas, docs.
  cpSync(project.manifestPath, join(stage, "tapaworker.resource.yaml"));
  for (const a of project.validation.manifest?.actions ?? []) {
    for (const ref of [a.input_schema, a.output_schema]) {
      if (typeof ref === "string") {
        mkdirSync(dirname(join(stage, ref)), { recursive: true });
        cpSync(join(dir, ref), join(stage, ref));
      }
    }
  }
  mkdirSync(join(stage, "docs"), { recursive: true });
  if (existsSync(join(dir, m.docs.readme))) cpSync(join(dir, m.docs.readme), join(stage, "docs", "README.md"));
  writeFileSync(join(stage, "docs", "ACTIONS.md"), generateDocs(resolved as unknown as ResolvedManifest));
  if (m.instructions) cpSync(join(dir, m.instructions), join(stage, "docs", basename(m.instructions)));
  // A packaged Worker's bundled skills (spec 1.8): each instructions file lives in the project's docs/ folder.
  for (const sk of (m as { worker?: { skills?: Array<{ instructions: string }> } }).worker?.skills ?? []) {
    cpSync(join(dir, "docs", sk.instructions), join(stage, "docs", sk.instructions));
  }

  // SBOM and provenance.
  const epoch = sourceDateEpoch();
  writeFileSync(
    join(stage, "sbom.json"),
    JSON.stringify(
      buildSbom({ id: m.id, version: m.version, license: m.license, components, tool: { name: "@tapaworker/cli", version: cliVersion() }, ...(epoch !== undefined ? { timestamp: isoAt(epoch) } : {}) }),
      null,
      2,
    ) + "\n",
  );
  const commit = git(dir, ["rev-parse", "HEAD"]);
  const depFile = m.dependencies?.file;
  const provenance = {
    format: "tapaworker.provenance/1",
    builder: { name: "@tapaworker/cli", version: cliVersion() },
    build: {
      started_at: isoAt(epoch),
      finished_at: isoAt(epoch),
      host_os: process.platform,
      language_version: languageVersion,
      ...(language === "typescript" ? { bundler: "esbuild" } : {}),
      ...(language === "python" ? { platform: opts.hostPlatform ? "host" : opts.arch === "arm64" ? "manylinux2014_aarch64" : "manylinux2014_x86_64" } : {}),
    },
    source: {
      git_commit: commit ?? null,
      git_dirty: commit ? (git(dir, ["status", "--porcelain"]) ?? "") !== "" : null,
      repository: stripCredentials(git(dir, ["config", "--get", "remote.origin.url"]) ?? m.metadata?.repository),
    },
    inputs: {
      manifest_sha256: sha256(readFileSync(project.manifestPath)),
      dependency_file_sha256: depFile && existsSync(join(dir, depFile)) ? sha256(readFileSync(join(dir, depFile))) : null,
      ...(existsSync(join(dir, "package-lock.json")) ? { lockfile_sha256: sha256(readFileSync(join(dir, "package-lock.json"))) } : {}),
    },
    sdk: sdk ?? null,
    spec_version: specVersion(),
  };
  writeFileSync(join(stage, "provenance.json"), JSON.stringify(provenance, null, 2) + "\n");
  // Keep the resolved manifest for package (it adds the artifact block).
  writeFileSync(join(dir, WORK_DIR, "build", "resolved-manifest.json"), JSON.stringify(resolved, null, 2) + "\n");
  return { projectDir: dir, stagingDir: stage, manifest: resolved as unknown as ResolvedManifest, language, sdk };
}

export async function packageProject(opts: PackageOptions = {}): Promise<PackageResult> {
  const progress = opts.onProgress ?? (() => undefined);
  const built = await buildProject(opts);
  const { stagingDir: stage, manifest: m } = built;
  const epoch = sourceDateEpoch();

  // test-results.json
  let report: TestReport;
  if (opts.skipTests) {
    const { ReportBuilder } = await import("@tapaworker/testing");
    const b = new ReportBuilder();
    b.fail("Execution Tests", "tests", "skipped with --skip-tests; the registry only accepts READY_FOR_REVIEW artifacts");
    report = b.build({ resource: { id: m.id, version: m.version }, sdk: built.sdk ?? { language: "typescript", name: "@tapaworker/resource-sdk", version: "unknown" }, generatedAt: isoAt(epoch) });
  } else {
    const suite = await runTestSuite({ ...(opts.project ? { project: opts.project } : {}), offline: opts.offline ?? false, onProgress: progress, generatedAt: isoAt(epoch) });
    report = suite.report;
  }
  if (report.result !== "READY_FOR_REVIEW" && !opts.allowNotReady && !opts.skipTests) {
    const failed = report.sections.flatMap((s) => s.checks.filter((c) => c.status === "failed").map((c) => `${s.name}: ${c.name}`));
    throw new CliError(`Tests failed, so no artifact was written (${failed.slice(0, 3).join("; ")}${failed.length > 3 ? "; ..." : ""})`, {
      hint: "Run `tapaworker test` to see the report, or pass --allow-not-ready to write it anyway (the registry will reject it).",
      code: "not_ready",
    });
  }
  writeFileSync(join(stage, "test-results.json"), JSON.stringify(report, null, 2) + "\n");

  // checksums, content digest, manifest.json
  progress("Writing checksums");
  const members = (): string[] =>
    walk(stage)
      .map((f) => relative(stage, f).split(sep).join("/"))
      .filter((p) => p !== "checksums.sha256" && p !== "signature.json");
  rmSync(join(stage, "manifest.json"), { force: true });
  rmSync(join(stage, "signature.json"), { force: true });
  const lineFor = (p: string) => `${sha256(readFileSync(join(stage, p)))}  ${p}`;
  const byPath = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  const contentLines = members().filter((p) => p !== "manifest.json").sort(byPath).map(lineFor);
  const contentDigest = "sha256:" + sha256(contentLines.join("\n") + "\n");
  const manifestJson = {
    ...m,
    artifact: { format: "tapaworker.artifact/1", spec_version: specVersion(), content_digest: contentDigest, built_at: isoAt(epoch) },
  };
  writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifestJson, null, 2) + "\n");
  const allLines = members().sort(byPath).map(lineFor);
  writeFileSync(join(stage, "checksums.sha256"), allLines.join("\n") + "\n");

  // The archive.
  progress("Creating the archive");
  const entries: TarEntry[] = walk(stage).map((f) => ({ path: relative(stage, f).split(sep).join("/"), data: readFileSync(f) }));
  const tgz = createTarGz(entries, epoch ?? 0);
  const outDir = opts.outDir ?? join(built.projectDir, "dist");
  mkdirSync(outDir, { recursive: true });
  const artifactPath = join(outDir, `${m.id}-${m.version}.tapaworker.tgz`);
  writeFileSync(artifactPath, tgz);
  const files = entries
    .map((e) => ({ path: e.path, size: e.data.length, sha256: sha256(e.data) }))
    .sort((a, b) => byPath(a.path, b.path));
  return { ...built, artifactPath, contentDigest, report, files };
}
