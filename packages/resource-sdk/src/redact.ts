/** Secret redaction for logs and error details. Secrets must never reach logs, stdout or error messages. */
export const REDACTED = "[REDACTED]";

const SECRET_KEY =
  /(^|[_\-.])(secret|token|password|passwd|api[_-]?key|apikey|authorization|cookie|private[_-]?key|credentials?)($|[_\-.])/i;

export class Redactor {
  private readonly values: string[];

  constructor(secretValues: Iterable<unknown>) {
    // Longest first so overlapping secrets are fully masked; ignore trivially short values.
    this.values = [...new Set([...secretValues].filter((v): v is string => typeof v === "string" && v.length >= 4))].sort(
      (a, b) => b.length - a.length,
    );
  }

  text(input: string): string {
    let out = input;
    for (const v of this.values) if (out.includes(v)) out = out.split(v).join(REDACTED);
    return out;
  }

  /**
   * Redact secret values inside any JSON-like value. Keys that look secret (api_key, token, password...) are
   * masked too unless `byKey` is false (output values are only value-redacted, per the spec).
   */
  value(input: unknown, depth = 0, maxDepth = 12, byKey = maxDepth !== Infinity): unknown {
    if (depth > maxDepth) return "[Truncated]";
    if (typeof input === "string") return this.text(input);
    if (Array.isArray(input)) return input.map((v) => this.value(v, depth + 1, maxDepth, byKey));
    if (input instanceof Error) return this.text(`${input.name}: ${input.message}`);
    if (input && typeof input === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        out[k] =
          byKey && isSecretKey(k) && v !== null && v !== undefined && typeof v !== "boolean"
            ? REDACTED
            : this.value(v, depth + 1, maxDepth, byKey);
      }
      return out;
    }
    return input;
  }
}

/** True for keys like `api_key`, `apiKey`, `Authorization`, `access_token`, `db-password` (not `max_tokens`). */
export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
}
