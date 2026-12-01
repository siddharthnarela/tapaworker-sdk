/**
 * Normalised errors for tapaworker.invoke/1.
 *
 * Throw a `TapaworkerError` (or use the `errors.*` helpers) from an action to return a structured error.
 * Anything else that is thrown becomes `INTERNAL` with its details redacted.
 */

export const ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_OUTPUT",
  "PERMISSION_DENIED",
  "CONFIG_MISSING",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "RATE_LIMITED",
  "UPSTREAM_ERROR",
  "TIMEOUT",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** Default `retryable` per code (spec/error-codes.yaml). */
export const DEFAULT_RETRYABLE: Readonly<Record<ErrorCode, boolean>> = {
  INVALID_INPUT: false,
  INVALID_OUTPUT: false,
  PERMISSION_DENIED: false,
  CONFIG_MISSING: false,
  UNAUTHORIZED: false,
  NOT_FOUND: false,
  RATE_LIMITED: true,
  UPSTREAM_ERROR: true,
  TIMEOUT: true,
  INTERNAL: false,
};

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export interface TapaworkerErrorOptions {
  retryable?: boolean;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class TapaworkerError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, options: TapaworkerErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "TapaworkerError";
    if (!isErrorCode(code)) throw new TypeError(`Unknown TapAworker error code: ${String(code)}`);
    this.code = code;
    this.retryable = options.retryable ?? DEFAULT_RETRYABLE[code];
    this.details = options.details;
  }

  toJSON(): ErrorBody {
    const body: ErrorBody = { code: this.code, message: this.message, retryable: this.retryable };
    if (this.details !== undefined) body.details = this.details;
    return body;
  }
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

/** Duck-typed check so errors thrown by another copy of the SDK are still recognised. */
export function isTapaworkerError(value: unknown): value is TapaworkerError {
  return (
    value instanceof TapaworkerError ||
    (typeof value === "object" &&
      value !== null &&
      (value as { name?: unknown }).name === "TapaworkerError" &&
      isErrorCode((value as { code?: unknown }).code) &&
      typeof (value as { message?: unknown }).message === "string")
  );
}

type Helper = (message: string, options?: TapaworkerErrorOptions) => TapaworkerError;
const helper =
  (code: ErrorCode): Helper =>
  (message, options) =>
    new TapaworkerError(code, message, options);

/** Shorthand constructors: `throw errors.notFound("No such order")`. */
export const errors = {
  invalidInput: helper("INVALID_INPUT"),
  invalidOutput: helper("INVALID_OUTPUT"),
  permissionDenied: helper("PERMISSION_DENIED"),
  configMissing: helper("CONFIG_MISSING"),
  unauthorized: helper("UNAUTHORIZED"),
  notFound: helper("NOT_FOUND"),
  rateLimited: helper("RATE_LIMITED"),
  upstream: helper("UPSTREAM_ERROR"),
  timeout: helper("TIMEOUT"),
  internal: helper("INTERNAL"),
} as const;

/**
 * Map an upstream HTTP status to the right error. Use it after `ctx.fetch` when `!res.ok`.
 * 401/403 -> UNAUTHORIZED, 404 -> NOT_FOUND, 429 -> RATE_LIMITED, 408/5xx -> UPSTREAM_ERROR (retryable),
 * other 4xx -> UPSTREAM_ERROR (not retryable).
 */
export function errorFromStatus(status: number, message?: string, details?: Record<string, unknown>): TapaworkerError {
  const text = message ?? `Upstream service responded with HTTP ${status}`;
  const opts = { details: { status, ...details } };
  if (status === 401 || status === 403) return new TapaworkerError("UNAUTHORIZED", text, opts);
  if (status === 404) return new TapaworkerError("NOT_FOUND", text, opts);
  if (status === 429) return new TapaworkerError("RATE_LIMITED", text, opts);
  if (status === 408 || status >= 500) return new TapaworkerError("UPSTREAM_ERROR", text, opts);
  return new TapaworkerError("UPSTREAM_ERROR", text, { ...opts, retryable: false });
}

/** Convert anything thrown into a protocol error body. Unknown errors become INTERNAL with redacted details. */
export function normalizeError(err: unknown): ErrorBody {
  if (isTapaworkerError(err)) {
    const body: ErrorBody = {
      code: err.code,
      message: err.message,
      retryable: typeof err.retryable === "boolean" ? err.retryable : DEFAULT_RETRYABLE[err.code],
    };
    if (err.details !== undefined) body.details = err.details;
    return body;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return { code: "TIMEOUT", message: "The action was aborted because its deadline passed", retryable: true };
  }
  return {
    code: "INTERNAL",
    message: "The resource failed with an unexpected error",
    retryable: false,
  };
}
