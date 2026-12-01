/**
 * Read-only SQL guard. Defence in depth: the database user MUST be read-only as well; this check gives a clear
 * INVALID_INPUT before anything is sent, and blocks stacked statements and data-changing keywords.
 */
const FORBIDDEN = /\b(insert|update|delete|merge|upsert|drop|alter|create|truncate|grant|revoke|copy|call|do|execute|vacuum|analyze|reindex|cluster|lock|set|reset|comment|refresh|listen|notify|attach|detach|pragma|into)\b/i;

/** Remove string literals, quoted identifiers and comments so keywords inside them do not count. */
export function stripLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''");
}

/** Returns a reason when the SQL is not a single read-only query, otherwise undefined. */
export function readOnlyProblem(sql: string): string | undefined {
  const code = stripLiterals(sql).trim().replace(/;\s*$/, "");
  if (code.includes(";")) return "only one statement is allowed";
  if (!/^(select|with)\b/i.test(code)) return "only SELECT (or WITH ... SELECT) queries are allowed";
  const bad = FORBIDDEN.exec(code);
  if (bad) return `the keyword ${bad[1]!.toUpperCase()} is not allowed in a read-only query`;
  return undefined;
}
