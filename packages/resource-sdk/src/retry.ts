/** Retry and timeout helpers for calls to upstream services. */
import { TapaworkerError, isTapaworkerError } from "./errors.js";

export interface RetryOptions {
  /** Extra attempts after the first (default 3). */
  retries?: number;
  /** First backoff delay in ms (default 200). */
  minDelayMs?: number;
  /** Largest backoff delay in ms (default 5000). */
  maxDelayMs?: number;
  /** Exponential factor (default 2). */
  factor?: number;
  /** Randomise delays to avoid thundering herds (default true). */
  jitter?: boolean;
  /** Stop retrying when aborted (pass ctx.signal). */
  signal?: AbortSignal;
  /**
   * Decide whether an error is worth retrying. Default: TapaworkerErrors use their `retryable` flag;
   * other errors (network failures) are retried.
   */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new TapaworkerError("TIMEOUT", "Aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new TapaworkerError("TIMEOUT", "Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Run `fn` with exponential backoff. `attempt` starts at 1. */
export async function retry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const retries = Math.max(0, options.retries ?? 3);
  const min = options.minDelayMs ?? 200;
  const max = options.maxDelayMs ?? 5000;
  const factor = options.factor ?? 2;
  const shouldRetry =
    options.shouldRetry ?? ((err: unknown) => (isTapaworkerError(err) ? err.retryable : !(err instanceof TypeError && /invalid url/i.test(String(err)))));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt > retries || options.signal?.aborted || !shouldRetry(err, attempt)) throw err;
      let delay = Math.min(max, min * factor ** (attempt - 1));
      if (options.jitter !== false) delay = Math.round(delay / 2 + Math.random() * (delay / 2));
      options.onRetry?.(err, attempt, delay);
      await sleep(delay, options.signal);
    }
  }
}

/** Reject with TIMEOUT if `promise` does not settle within `ms`. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, message = `Timed out after ${ms} ms`): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TapaworkerError("TIMEOUT", message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
