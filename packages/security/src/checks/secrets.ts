import { lineAt, lineCol } from "../lexer.js";
import { finding } from "../finding.js";
import type { Finding, ScanContext, Severity } from "../types.js";

interface SecretPattern {
  rule: string;
  severity: Severity;
  what: string;
  re: RegExp;
  /** Index of the capture group holding the secret value (default 0: whole match). */
  group?: number;
}

/**
 * High-confidence provider formats. Each one has a fixed prefix or structure that makes
 * false positives rare. Order matters: the first pattern to claim a span wins.
 */
export const SECRET_PATTERNS: SecretPattern[] = [
  { rule: "secret.private-key", severity: "block", what: "private key block",
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { rule: "secret.aws-access-key", severity: "block", what: "AWS access key id",
    re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  { rule: "secret.aws-secret-key", severity: "block", what: "AWS secret access key",
    re: /\baws_?secret_?(?:access_?)?key\b["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi, group: 1 },
  { rule: "secret.anthropic-api-key", severity: "block", what: "Anthropic API key",
    re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{80,}/g },
  { rule: "secret.openai-api-key", severity: "block", what: "OpenAI API key",
    re: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})/g },
  { rule: "secret.github-token", severity: "block", what: "GitHub token",
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g },
  { rule: "secret.slack-token", severity: "block", what: "Slack token",
    re: /\bxox[abposr]-(?:\d+-)+[A-Za-z0-9-]{10,}/g },
  { rule: "secret.slack-webhook", severity: "block", what: "Slack incoming webhook URL",
    re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{20,}/g },
  { rule: "secret.stripe-live-key", severity: "block", what: "Stripe live secret key",
    re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g },
  { rule: "secret.stripe-test-key", severity: "warn", what: "Stripe test secret key",
    re: /\b(?:sk|rk)_test_[A-Za-z0-9]{20,}\b/g },
  { rule: "secret.razorpay-key-secret", severity: "block", what: "Razorpay key secret",
    re: /\brazorpay[_-]?(?:key[_-]?)?secret\b["']?\s*[:=]\s*["']([A-Za-z0-9]{20,32})["']/gi, group: 1 },
  { rule: "secret.razorpay-live-key-id", severity: "warn", what: "Razorpay live key id (its secret is usually stored next to it)",
    re: /\brzp_live_[A-Za-z0-9]{14}\b/g },
  { rule: "secret.google-api-key", severity: "block", what: "Google API key",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
];

/** Names that suggest a credential when assigned a literal. */
const SECRET_NAME = /(?:secret|passw(?:or)?d|passwd|pwd|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credential|signing[_-]?key)/i;
/** `name = "value"`, `name: "value"`, `"name": "value"`, `NAME=value` (dotenv). */
const ASSIGNMENT = /(?:^|[\s{,(])["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*(?::|=|:=)\s*(?:[A-Za-z_]+\()?["'`]([^"'`\s]{16,})["'`]/gm;
const DOTENV = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\s#]{16,})["']?\s*$/gm;
const PLACEHOLDER = /(your|xxx|\*\*\*|<|>|\$\{|\{\{|example|placeholder|changeme|change_me|dummy|redacted|sample|fake|mock|replace|test|todo|process\.env|os\.environ|ctx\.|config\.)/i;

/** `.env`, `.env.local`, `.env.production`... but not `.env.example` / `.env.sample` / `.env.template`. */
export function isDotenv(path: string): boolean {
  return /(^|\/)\.env(\.[\w-]+)?$/.test(path) && !/\.env\.(example|sample|template|dist)$/.test(path);
}

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Keep the first 4 characters of a secret, mask the rest. */
export function redact(value: string): string {
  if (value.length <= 8) return "****";
  return `${value.slice(0, 4)}${"*".repeat(Math.min(12, value.length - 4))}`;
}

function redactLine(line: string, value: string): string {
  const shown = line.split(value).join(redact(value)).trim();
  return shown.length > 160 ? `${shown.slice(0, 157)}...` : shown;
}

function looksGenerated(value: string): boolean {
  // Hex digests, UUIDs and integrity hashes are common and not credentials by themselves.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return true;
  if (/^sha(1|256|384|512)-/.test(value)) return true;
  if (/^[./A-Za-z_-]+$/.test(value) && !/\d/.test(value)) return true; // words and paths
  if (/^https?:\/\//.test(value) && !/@/.test(value)) return true;
  return false;
}

export function scanSecrets(ctx: ScanContext): Finding[] {
  const out: Finding[] = [];
  for (const file of ctx.files) {
    // In a project, .env is the sanctioned local secret store (SPEC 2.5): it must be git-ignored
    // and is never packaged, so its values are not findings. In an artifact it is always a finding.
    if (isDotenv(file.path) && ctx.kind === "project") {
      if (!ctx.dotenvIgnored) {
        out.push(finding({
          rule: "secret.dotenv-not-ignored", check: "secrets", severity: "block",
          message: ".env holds local secrets but is not listed in .gitignore",
          remediation: "Add `.env` to .gitignore (the templates do). If it was ever committed, rotate the secrets in it.",
          file: file.path, matched: file.path,
        }));
      }
      continue;
    }
    const src = file.content;
    const claimed: Array<[number, number]> = [];
    const overlaps = (a: number, b: number) => claimed.some(([x, y]) => a < y && b > x);

    for (const p of SECRET_PATTERNS) {
      p.re.lastIndex = 0;
      for (const m of src.matchAll(p.re)) {
        const value = p.group ? m[p.group] ?? m[0] : m[0];
        const start = m.index! + (p.group ? m[0].indexOf(value) : 0);
        if (overlaps(start, start + value.length)) continue;
        claimed.push([start, start + value.length]);
        // AWS's documented example credentials are allowed but noted.
        const isDocExample = /EXAMPLE/.test(value);
        const { line, column } = lineCol(src, start);
        out.push(finding({
          rule: p.rule,
          check: "secrets",
          severity: isDocExample ? "info" : p.severity,
          message: isDocExample ? `Documented example ${p.what} (not a real credential)` : `Hard-coded ${p.what}`,
          remediation: "Remove it from source, rotate it with the provider, and declare it as a `secret: true` configuration key read through ctx.",
          file: file.path, line, column,
          snippet: p.rule === "secret.private-key" ? m[0] : redactLine(lineAt(src, start), value),
          matched: value,
        }));
      }
    }

    const generic = (re: RegExp) => {
      re.lastIndex = 0;
      for (const m of src.matchAll(re)) {
        const name = m[1] ?? "";
        const value = m[2] ?? "";
        if (!SECRET_NAME.test(name) || PLACEHOLDER.test(value) || looksGenerated(value)) continue;
        if (shannonEntropy(value) < 3.5) continue;
        const start = m.index! + m[0].lastIndexOf(value);
        if (overlaps(start, start + value.length)) continue;
        claimed.push([start, start + value.length]);
        const { line, column } = lineCol(src, start);
        out.push(finding({
          rule: "secret.generic-high-entropy",
          check: "secrets",
          severity: "warn",
          message: `High-entropy value assigned to \`${name}\` looks like a credential`,
          remediation: "If it is a credential, move it to a `secret: true` configuration key. If it is not, add it to .tapaworker-security.yaml with a reason.",
          file: file.path, line, column,
          snippet: redactLine(lineAt(src, start), value),
          matched: value,
        }));
      }
    };
    generic(ASSIGNMENT);
    if (isDotenv(file.path) && ctx.kind === "artifact") generic(DOTENV);

    if (isDotenv(file.path) && ctx.kind === "artifact") {
      out.push(finding({
        rule: "secret.dotenv-packaged",
        check: "secrets",
        severity: "block",
        message: "The artifact contains a .env file; local secrets must never be packaged",
        remediation: "Remove .env from the package inputs and rotate any credential it held.",
        file: file.path,
        matched: file.path,
      }));
    }
  }
  return out;
}
