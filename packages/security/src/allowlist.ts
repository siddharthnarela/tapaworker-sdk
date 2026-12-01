import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import type { Finding, SourceFile, SuppressedFinding } from "./types.js";

export const ALLOWLIST_FILE = ".tapaworker-security.yaml";

/**
 * One allowlist entry. Every entry needs a `reason`; entries without one are rejected so that
 * suppressions stay reviewable (the platform's review re-runs the scanner and shows them).
 */
export interface AllowEntry {
  /** Exact finding, from the report's `fingerprint`. */
  fingerprint?: string;
  /** Rule id, e.g. `secret.generic-high-entropy`, or a prefix ending in `*` such as `ts.*`. */
  rule?: string;
  /** Glob on the finding's file (`**`, `*`, `?`). */
  path?: string;
  reason: string;
}

export interface Allowlist {
  entries: AllowEntry[];
  source: string;
  errors: string[];
}

export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function parseAllowlist(text: string, source: string): Allowlist {
  const errors: string[] = [];
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    return { entries: [], source, errors: [`${source}: not valid YAML (${(e as Error).message})`] };
  }
  const list = (doc as { allow?: unknown } | null)?.allow;
  if (list === undefined || list === null) return { entries: [], source, errors };
  if (!Array.isArray(list)) return { entries: [], source, errors: [`${source}: \`allow\` must be a list`] };
  const entries: AllowEntry[] = [];
  list.forEach((raw, i) => {
    const e = raw as Partial<AllowEntry> | null;
    if (!e || typeof e !== "object") { errors.push(`${source}: allow[${i}] must be a mapping`); return; }
    if (typeof e.reason !== "string" || e.reason.trim().length < 3) { errors.push(`${source}: allow[${i}] needs a reason`); return; }
    if (!e.fingerprint && !e.rule) { errors.push(`${source}: allow[${i}] needs a fingerprint or a rule`); return; }
    entries.push({
      reason: e.reason.trim(),
      ...(typeof e.fingerprint === "string" ? { fingerprint: e.fingerprint } : {}),
      ...(typeof e.rule === "string" ? { rule: e.rule } : {}),
      ...(typeof e.path === "string" ? { path: e.path } : {}),
    });
  });
  return { entries, source, errors };
}

export async function loadAllowlist(path: string): Promise<Allowlist | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  return parseAllowlist(text, ALLOWLIST_FILE);
}

function ruleMatches(pattern: string, rule: string): boolean {
  return pattern.endsWith("*") ? rule.startsWith(pattern.slice(0, -1)) : pattern === rule;
}

/** `tapaworker-security: ignore <rule> -- <reason>` on the finding's line or the line above. */
const PRAGMA = /tapaworker-security:\s*ignore(?:\[|\s+)([\w.*-]+)\]?\s*(?:--|:)\s*(\S.*?)\s*(?:\*\/|-->)?\s*$/;

function inlineSuppression(f: Finding, files: Map<string, SourceFile>): { reason: string; source: string } | undefined {
  if (!f.file || !f.line) return undefined;
  const file = files.get(f.file);
  if (!file) return undefined;
  const lines = file.content.split("\n");
  for (const ln of [f.line, f.line - 1]) {
    const m = PRAGMA.exec(lines[ln - 1] ?? "");
    if (m && ruleMatches(m[1]!, f.rule)) return { reason: m[2]!, source: `${f.file}:${ln}` };
  }
  return undefined;
}

export function applyAllowlist(findings: Finding[], allow: Allowlist | undefined, files: SourceFile[]): { kept: Finding[]; suppressed: SuppressedFinding[] } {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const kept: Finding[] = [];
  const suppressed: SuppressedFinding[] = [];
  for (const f of findings) {
    const entry = allow?.entries.find((e) =>
      (e.fingerprint ? e.fingerprint === f.fingerprint : true) &&
      (e.rule ? ruleMatches(e.rule, f.rule) : true) &&
      (e.path ? f.file !== undefined && globToRegExp(e.path).test(f.file) : true));
    if (entry) {
      suppressed.push({ ...f, suppressedBy: { reason: entry.reason, source: allow!.source } });
      continue;
    }
    const inline = inlineSuppression(f, byPath);
    if (inline) {
      suppressed.push({ ...f, suppressedBy: inline });
      continue;
    }
    kept.push(f);
  }
  return { kept, suppressed };
}
