/** The subset of a resolved manifest the SDK needs at invocation time. */
export interface RuntimeActionManifest {
  id: string;
  name?: string;
  description?: string;
  permissions?: string[];
  side_effects?: string;
  idempotent?: boolean;
  risk?: string;
  requires_approval?: boolean;
  timeout_seconds?: number;
  /** Inline JSON Schema once resolved (a path string in the source manifest). */
  input_schema?: unknown;
  output_schema?: unknown;
  [extra: string]: unknown;
}

export interface RuntimeConfigEntry {
  key: string;
  description?: string;
  secret?: boolean;
  default?: unknown;
}

export interface RuntimeManifest {
  id: string;
  version: string;
  name?: string;
  type?: string;
  permissions?: string[];
  network?: { allow?: string[] };
  configuration?: { required?: RuntimeConfigEntry[]; optional?: RuntimeConfigEntry[] };
  execution?: {
    timeout_seconds?: number;
    memory_mb?: number;
    retries?: { max?: number; backoff?: "none" | "fixed" | "exponential" };
  };
  actions?: RuntimeActionManifest[];
  /** workflow only */
  steps?: Array<{ id: string; uses: string; with?: Record<string, unknown>; when?: string; on_error?: "fail" | "continue" | "retry" }>;
  dependencies?: { file?: string; resources?: Array<{ id: string; version: string }> };
  /** knowledge_processor only */
  accepts?: string[];
  produces?: string[];
  [extra: string]: unknown;
}
