/** Wire types for tapaworker.invoke/1 and tapaworker.describe/1 (canonical: spec/). */
import type { ErrorBody } from "./errors.js";

export const SPEC_VERSION = "1.8.0";

export const INVOKE_PROTOCOL = "tapaworker.invoke/1" as const;
export const DESCRIBE_PROTOCOL = "tapaworker.describe/1" as const;

export interface InvocationContextWire {
  workspace_id: string;
  department_id?: string | null;
  worker_id: string;
  unit_id?: string | null;
  task_id?: string | null;
  call_id?: string | null;
  objective_id?: string | null;
  /** Permissions the workspace granted for this invocation. */
  permissions: string[];
  locale: string;
  timezone: string;
  /** Absolute deadline, Unix epoch milliseconds. */
  deadline_ms: number;
  trace_id: string;
  env: "local" | "staging" | "prod";
  [extra: string]: unknown;
}

export interface InvokeRequest {
  protocol: typeof INVOKE_PROTOCOL;
  invocation_id: string;
  resource: { id: string; version: string };
  action: string;
  input: unknown;
  context: InvocationContextWire;
  config?: Record<string, unknown>;
  secrets?: Record<string, string>;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  level: LogLevel;
  message: string;
  /** RFC 3339 UTC timestamp. */
  at: string;
  fields?: Record<string, unknown>;
}

export interface InvokeResponse {
  protocol: typeof INVOKE_PROTOCOL;
  invocation_id: string;
  status: "ok" | "error";
  output?: unknown;
  error?: ErrorBody;
  logs: LogEntry[];
  metrics: { duration_ms: number; [extra: string]: unknown };
  usage?: Record<string, unknown>;
}

export interface DescribeRequest {
  protocol: typeof DESCRIBE_PROTOCOL;
}

/** What the code registers for one action (used to check the manifest against the handlers). */
export interface DescribedAction {
  id: string;
  description?: string;
  permissions: string[];
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
}

export interface DescribeResponse {
  protocol: typeof DESCRIBE_PROTOCOL;
  status: "ok" | "error";
  /** The resolved manifest: defaults applied, schemas inlined. */
  manifest?: Record<string, unknown>;
  sdk?: { language: "typescript" | "python"; name: string; version: string };
  error?: { code: string; message: string; details?: Record<string, unknown> };
  /** Extension (TypeScript SDK): what the code registers, for diagnostics. */
  "x-handlers"?: DescribedAction[];
}
