import type { InvokeRequest, RuntimeManifest } from "../src/index.js";

export function request(action: string, input: unknown, over: Partial<InvokeRequest> & { permissions?: string[]; env?: "local" | "prod"; deadlineIn?: number } = {}): InvokeRequest {
  return {
    protocol: "tapaworker.invoke/1",
    invocation_id: "inv_test",
    resource: { id: "test-resource", version: "1.0.0" },
    action,
    input,
    context: {
      workspace_id: "ws_1",
      department_id: null,
      worker_id: "wkr_1",
      permissions: over.permissions ?? [],
      locale: "en-IN",
      timezone: "Asia/Kolkata",
      deadline_ms: Date.now() + (over.deadlineIn ?? 30_000),
      trace_id: "tr_1",
      env: over.env ?? "prod",
    },
    config: over.config ?? {},
    secrets: over.secrets ?? {},
    ...(over.resource ? { resource: over.resource } : {}),
  };
}

export function manifest(over: Partial<RuntimeManifest> = {}): RuntimeManifest {
  return { id: "test-resource", version: "1.0.0", permissions: [], network: { allow: [] }, actions: [], ...over };
}
