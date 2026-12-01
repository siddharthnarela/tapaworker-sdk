/**
 * Workflow engine (SPEC.md section 2.7, "Workflows"): runs a workflow's `steps` for its `run` action.
 * Templates and `when` conditions are data lookups only; nothing is ever evaluated as code.
 */
import { TapaworkerError, isTapaworkerError, normalizeError, type ErrorBody } from "./errors.js";

export interface WorkflowStep {
  id: string;
  uses: string;
  with?: Record<string, unknown>;
  when?: string;
  on_error?: "fail" | "continue" | "retry";
}

export interface StepResult {
  status: "ok" | "error" | "skipped";
  output?: unknown;
  error?: ErrorBody;
}

export interface WorkflowScope {
  input: unknown;
  config: Record<string, unknown>;
  steps: Record<string, StepResult>;
}

export interface WorkflowRunOptions {
  steps: WorkflowStep[];
  input: unknown;
  config: Record<string, unknown>;
  retries: { max: number; backoff: "none" | "fixed" | "exponential" };
  /** Run an action of this resource in process. */
  runLocal(actionId: string, input: unknown): Promise<unknown>;
  /** Run another resource's action through ctx.resources.invoke. */
  runRemote(ref: { id: string; version: string }, action: string, input: unknown): Promise<unknown>;
  log?(message: string, fields?: Record<string, unknown>): void;
  signal?: AbortSignal;
}

const TEMPLATE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const WHOLE_TEMPLATE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;

/** Look up `input.a.b`, `steps.<id>.output.x`, `steps.<id>.status` or `config.k`. Missing paths give null. */
export function resolveReference(ref: string, scope: WorkflowScope): unknown {
  const parts = ref.trim().split(".");
  const root = parts.shift();
  let cur: unknown;
  if (root === "input") cur = scope.input;
  else if (root === "config") cur = scope.config;
  else if (root === "steps") {
    const stepId = parts.shift();
    const step = stepId ? scope.steps[stepId] : undefined;
    if (!step) return null;
    const field = parts.shift();
    if (field === "status") return parts.length === 0 ? step.status : null;
    if (field !== "output") return null;
    cur = step.output;
  } else {
    return null; // secrets and anything else are not addressable
  }
  for (const p of parts) {
    if (cur === null || cur === undefined) return null;
    if (Array.isArray(cur) && /^\d+$/.test(p)) cur = cur[Number(p)];
    else if (typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, p)) cur = (cur as Record<string, unknown>)[p];
    else return null;
  }
  return cur === undefined ? null : cur;
}

/**
 * JSON text exactly as Python's json.dumps writes it (", " and ": " separators, non-ASCII escaped), so a
 * template interpolates identically in both SDKs.
 */
export function pythonJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `[${v.map(pythonJson).join(", ")}]`;
  if (typeof v === "object") return `{${Object.entries(v as Record<string, unknown>).map(([k, x]) => `${pythonJson(k)}: ${pythonJson(x)}`).join(", ")}}`;
  return "null";
}

function asText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  return pythonJson(v);
}

/** Render `with` templates. A string that is exactly one template keeps the referenced value's JSON type. */
export function renderTemplates(value: unknown, scope: WorkflowScope): unknown {
  if (typeof value === "string") {
    const whole = WHOLE_TEMPLATE.exec(value);
    if (whole) return resolveReference(whole[1] as string, scope);
    return value.replace(TEMPLATE, (_m, ref: string) => asText(resolveReference(ref, scope)));
  }
  if (Array.isArray(value)) return value.map((v) => renderTemplates(v, scope));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderTemplates(v, scope)]));
  }
  return value;
}

type Token = { kind: "literal"; value: unknown } | { kind: "ref"; ref: string };
const OPS = ["==", "!=", ">=", "<=", ">", "<"] as const;
type Op = (typeof OPS)[number];

function parseOperand(text: string): Token {
  const t = text.trim();
  if (t === "") throw new Error("empty operand");
  if (/^(input|config|steps)(\.[A-Za-z0-9_-]+)*$/.test(t)) return { kind: "ref", ref: t };
  try {
    const value: unknown = JSON.parse(t);
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) return { kind: "literal", value };
  } catch {
    /* fall through */
  }
  throw new Error(`"${t}" is neither a reference (input.x, steps.<id>.output.x, config.k) nor a JSON literal`);
}

/** Split "a <op> b" at the first operator outside a string literal. */
function splitCondition(expr: string): [string, Op, string] | undefined {
  let inString = false;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "\\" && inString) {
      i++;
      continue;
    }
    if (c === '"') inString = !inString;
    if (inString) continue;
    for (const op of OPS) {
      if (expr.startsWith(op, i)) return [expr.slice(0, i), op, expr.slice(i + op.length)];
    }
  }
  return undefined;
}

export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Evaluate a `when` condition. Throws on a malformed expression. */
export function evaluateCondition(expr: string, scope: WorkflowScope): boolean {
  const value = (t: Token) => (t.kind === "ref" ? resolveReference(t.ref, scope) : t.value);
  const split = splitCondition(expr);
  if (!split) {
    let e = expr.trim();
    let negate = false;
    if (e.startsWith("!")) {
      negate = true;
      e = e.slice(1);
    }
    const r = truthy(value(parseOperand(e)));
    return negate ? !r : r;
  }
  const [l, op, r] = split;
  const a = value(parseOperand(l));
  const b = value(parseOperand(r));
  switch (op) {
    case "==":
      return sameJson(a, b);
    case "!=":
      return !sameJson(a, b);
    default: {
      const comparable = (typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string");
      if (!comparable) return false;
      const x = a as number | string;
      const y = b as number | string;
      return op === ">" ? x > y : op === ">=" ? x >= y : op === "<" ? x < y : x <= y;
    }
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** Run the steps in order and return the output of the last step whose status is ok. */
export async function runWorkflow(opts: WorkflowRunOptions): Promise<{ output: unknown; steps: Record<string, StepResult> }> {
  const scope: WorkflowScope = { input: opts.input, config: opts.config, steps: {} };
  let lastOk: unknown = null;
  let anyOk = false;
  for (const step of opts.steps) {
    if (step.when !== undefined) {
      let pass: boolean;
      try {
        pass = evaluateCondition(step.when, scope);
      } catch (err) {
        throw new TapaworkerError("INTERNAL", `Workflow step "${step.id}" has an invalid when condition: ${(err as Error).message}`);
      }
      if (!pass) {
        scope.steps[step.id] = { status: "skipped" };
        opts.log?.("workflow step skipped", { step: step.id });
        continue;
      }
    }
    const input = renderTemplates(step.with ?? {}, scope);
    const attempts = step.on_error === "retry" ? 1 + Math.max(0, opts.retries.max) : 1;
    let result: StepResult | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const output = await runStep(step, input, opts);
        result = { status: "ok", output };
        break;
      } catch (err) {
        const body = normalizeError(err);
        result = { status: "error", error: body };
        const retryable = isTapaworkerError(err) ? err.retryable : false;
        if (attempt < attempts && retryable) {
          const delay = opts.retries.backoff === "none" ? 0 : opts.retries.backoff === "fixed" ? 500 : 250 * 2 ** (attempt - 1);
          opts.log?.("workflow step failed; retrying", { step: step.id, attempt, code: body.code });
          await sleep(delay, opts.signal);
          continue;
        }
        break;
      }
    }
    scope.steps[step.id] = result as StepResult;
    opts.log?.("workflow step finished", { step: step.id, status: result?.status });
    if (result?.status === "ok") {
      lastOk = result.output;
      anyOk = true;
    } else if (result?.status === "error" && (step.on_error ?? "fail") !== "continue") {
      const e = result.error as ErrorBody;
      throw new TapaworkerError(e.code, `Workflow step "${step.id}" failed: ${e.message}`, {
        retryable: e.retryable,
        details: { step: step.id, ...(e.details ?? {}) },
      });
    }
  }
  return { output: anyOk ? lastOk : null, steps: scope.steps };
}

async function runStep(step: WorkflowStep, input: unknown, opts: WorkflowRunOptions): Promise<unknown> {
  if (step.uses.startsWith("action:")) return opts.runLocal(step.uses.slice("action:".length), input);
  const m = /^([a-z][a-z0-9-]{2,62})@([^#\s]+)#([a-z][a-z0-9_]{0,63})$/.exec(step.uses);
  if (!m) throw new TapaworkerError("INTERNAL", `Workflow step "${step.id}" has an invalid uses: ${step.uses}`);
  return opts.runRemote({ id: m[1] as string, version: m[2] as string }, m[3] as string, input);
}
