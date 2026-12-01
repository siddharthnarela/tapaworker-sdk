/** Build tapaworker.invoke/1 requests with sensible local defaults. */
import { randomUUID } from "node:crypto";
import type { InvokeRequest, InvocationContextWire } from "@tapaworker/resource-sdk";

export interface RequestOptions {
  resource?: { id: string; version: string };
  /** Granted permissions. Default: everything the manifest declares. */
  permissions?: string[];
  config?: Record<string, unknown>;
  secrets?: Record<string, string>;
  /** Overrides for the context (workspace_id, locale, deadline_ms, env, ...). */
  context?: Partial<InvocationContextWire>;
  invocationId?: string;
  /** Milliseconds from now until the deadline (default 60 000). */
  deadlineInMs?: number;
}

/** A local mock context: workspace "ws_local", worker "wkr_local", env "local". */
export function mockContext(overrides: Partial<InvocationContextWire> = {}, permissions: string[] = []): InvocationContextWire {
  return {
    workspace_id: "ws_local",
    department_id: null,
    worker_id: "wkr_local",
    unit_id: null,
    task_id: null,
    call_id: null,
    objective_id: null,
    permissions,
    locale: "en-IN",
    timezone: "Asia/Kolkata",
    deadline_ms: Date.now() + 60_000,
    trace_id: `tr_${randomUUID().slice(0, 8)}`,
    env: "local",
    ...overrides,
  };
}

export function buildRequest(action: string, input: unknown, opts: RequestOptions = {}): InvokeRequest {
  const ctx = mockContext(opts.context ?? {}, opts.permissions ?? []);
  if (opts.deadlineInMs !== undefined && opts.context?.deadline_ms === undefined) ctx.deadline_ms = Date.now() + opts.deadlineInMs;
  return {
    protocol: "tapaworker.invoke/1",
    invocation_id: opts.invocationId ?? `inv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    resource: opts.resource ?? { id: "local-resource", version: "0.0.0" },
    action,
    input,
    context: ctx,
    config: opts.config ?? {},
    secrets: opts.secrets ?? {},
  };
}
