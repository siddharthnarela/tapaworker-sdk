// GENERATED from spec/permissions.yaml by scripts/sync-spec.mjs. Do not edit by hand.
export interface PermissionInfo { risk: "low" | "medium" | "high"; effect: "read" | "write" | "external"; implies: string[] }
export const SPEC_PERMISSIONS_VERSION = "1.0";
export const PERMISSIONS: Record<string, PermissionInfo> = {
  "internet.read": { risk: "medium", effect: "read", implies: [] },
  "internet.write": { risk: "medium", effect: "external", implies: ["internet.read"] },
  "knowledge.read": { risk: "low", effect: "read", implies: [] },
  "knowledge.write": { risk: "medium", effect: "write", implies: ["knowledge.read"] },
  "crm.read": { risk: "medium", effect: "read", implies: [] },
  "crm.write": { risk: "medium", effect: "write", implies: ["crm.read"] },
  "email.send": { risk: "high", effect: "external", implies: [] },
  "calendar.read": { risk: "low", effect: "read", implies: [] },
  "calendar.write": { risk: "medium", effect: "write", implies: ["calendar.read"] },
  "files.read": { risk: "medium", effect: "read", implies: [] },
  "files.write": { risk: "medium", effect: "write", implies: ["files.read"] },
  "sheets.read": { risk: "low", effect: "read", implies: [] },
  "sheets.write": { risk: "medium", effect: "write", implies: ["sheets.read"] },
  "messaging.send": { risk: "high", effect: "external", implies: [] },
  "payments.read": { risk: "high", effect: "read", implies: [] },
  "database.read": { risk: "medium", effect: "read", implies: [] },
  "database.write": { risk: "high", effect: "write", implies: ["database.read"] },
  "workspace.read": { risk: "low", effect: "read", implies: [] },
};
