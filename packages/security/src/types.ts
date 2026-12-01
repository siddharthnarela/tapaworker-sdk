/** Severity of a finding. `block` fails `tapaworker test` and `tapaworker package`. */
export type Severity = "block" | "warn" | "info";

/** Check families. `artifact` (archive integrity) only runs when scanning a .tapaworker.tgz. */
export type CheckId = "secrets" | "dependencies" | "static" | "manifest" | "artifact";

export type Language = "typescript" | "python";

/** One file the scanner looks at. Paths are POSIX-style and relative to the project (or artifact `code/`) root. */
export interface SourceFile {
  path: string;
  content: string;
  /** True for test files and fixtures: they are scanned for secrets but not for runtime static rules. */
  isTest: boolean;
  /**
   * True for bundled or vendored code inside an artifact (`code/index.mjs`, `code/vendor/`). It is scanned
   * for secrets only: static rules would report the bundled SDK and dependencies, so they run on project sources.
   */
  bundled?: boolean;
}

export interface Finding {
  /** Stable rule id, for example `secret.aws-access-key` or `ts.child-process`. */
  rule: string;
  check: CheckId;
  severity: Severity;
  message: string;
  /** What to do about it. */
  remediation?: string;
  file?: string;
  line?: number;
  column?: number;
  /** The offending text with any secret value redacted. */
  snippet?: string;
  /** Stable hash of rule + file + matched text, usable in the allowlist. */
  fingerprint: string;
}

export interface SuppressedFinding extends Finding {
  suppressedBy: { reason: string; source: string };
}

export type CheckStatus = "ran" | "skipped" | "error";

export interface CheckResult {
  id: CheckId;
  status: CheckStatus;
  /** Why it was skipped or failed, or what it covered. Never empty for skipped/error. */
  note?: string;
  /** Tool used, for example `npm audit` or `pip-audit 2.7.3`. */
  tool?: string;
}

export interface SecurityReport {
  schema: "tapaworker.security-report/1";
  tool: { name: "@tapaworker/security"; version: string };
  generatedAt: string;
  target: {
    kind: "project" | "artifact";
    path: string;
    language?: Language;
    resourceId?: string;
    resourceVersion?: string;
  };
  /** `passed` is false when any unsuppressed `block` finding exists, or (with `strict`) any check did not run. */
  summary: {
    passed: boolean;
    complete: boolean;
    block: number;
    warn: number;
    info: number;
    suppressed: number;
    filesScanned: number;
  };
  checks: CheckResult[];
  findings: Finding[];
  suppressed: SuppressedFinding[];
}

/** Parsed resource manifest, kept loose on purpose: the validator in `@tapaworker/manifest` owns strict validation. */
export interface ManifestLike {
  id?: string;
  version?: string;
  type?: string;
  runtime?: { language?: string; entry?: string; [k: string]: unknown };
  permissions?: unknown;
  network?: { allow?: unknown; [k: string]: unknown };
  configuration?: unknown;
  auth?: unknown;
  actions?: unknown;
  [k: string]: unknown;
}

export interface ScanContext {
  root: string;
  kind: "project" | "artifact";
  language: Language | undefined;
  files: SourceFile[];
  manifest: ManifestLike | undefined;
  manifestFile: string | undefined;
  manifestText: string | undefined;
  /** Configuration keys declared in the manifest. */
  declaredConfig: Set<string>;
  /** Hosts/patterns from `network.allow`. */
  networkAllow: string[];
  /** Whether a .gitignore in the project (or up to 4 parent directories) ignores `.env`. */
  dotenvIgnored: boolean;
}

export interface ScanOptions {
  /** Which checks to run. Default: all four. */
  checks?: CheckId[];
  /** Force the language instead of reading `runtime.language`. */
  language?: Language;
  /** Treat skipped or failed checks as a failure (`passed: false`). Use in CI. */
  strict?: boolean;
  /** Path to an allowlist file. Default: `.tapaworker-security.yaml` in the project root, if present. */
  allowlistFile?: string;
  /** Do not run dependency audits (they need network access). Recorded as skipped, never as a pass. */
  offline?: boolean;
  /** Override how external tools are run (tests use this). */
  exec?: ExecFn;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the binary could not be started at all (ENOENT). */
  missing?: boolean;
}

export type ExecFn = (cmd: string, args: string[], opts: { cwd: string; timeoutMs: number }) => Promise<ExecResult>;
