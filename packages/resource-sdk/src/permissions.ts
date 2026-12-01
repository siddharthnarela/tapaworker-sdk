/**
 * Permission helpers used by the SDK at invocation time.
 * The vocabulary is canonical in spec/permissions.yaml; only `implies` matters here.
 */
export const PERMISSION_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  "internet.write": ["internet.read"],
  "knowledge.write": ["knowledge.read"],
  "crm.write": ["crm.read"],
  "calendar.write": ["calendar.read"],
  "files.write": ["files.read"],
  "sheets.write": ["sheets.read"],
  "database.write": ["database.read"],
};

/** Expand a permission list with everything it implies. */
export function expandPermissions(perms: Iterable<string>, implies = PERMISSION_IMPLIES): Set<string> {
  const out = new Set<string>();
  const stack = [...perms];
  while (stack.length > 0) {
    const p = stack.pop() as string;
    if (out.has(p)) continue;
    out.add(p);
    for (const q of implies[p] ?? []) stack.push(q);
  }
  return out;
}

/** Permissions in `needed` that `granted` (expanded) does not cover. */
export function missingPermissions(needed: Iterable<string>, granted: Iterable<string>): string[] {
  const have = expandPermissions(granted);
  return [...new Set(needed)].filter((p) => !have.has(p));
}
