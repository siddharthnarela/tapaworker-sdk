/**
 * The TypeScript implementation of the conformance resource (spec/conformance/README.md).
 * Its manifest (tapaworker.resource.yaml next to this directory) is ../conformance-resource.yaml plus runtime and
 * dependencies.file. The resource-sdk test suite runs every invoke fixture against it.
 */
import { Resource, TapaworkerError, jsonSchema, type ErrorCode } from "@tapaworker/resource-sdk";

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    });
  });

// The manifest's inline schemas are authoritative here; the code adds types only.
export default Resource.create({
  id: "conformance-resource",
  actions: {
    echo: {
      description: "Repeats the message and returns it with its length and the configured greeting.",
      input: jsonSchema<{ message: string; repeat?: number }>({
        type: "object",
        properties: { message: { type: "string", minLength: 1, maxLength: 1000 }, repeat: { type: "integer", minimum: 1, maximum: 5, default: 1 } },
        required: ["message"],
        additionalProperties: false,
      }),
      execute(input, ctx) {
        const message = Array.from({ length: input.repeat ?? 1 }, () => input.message).join(" ");
        return { message, length: message.length, greeting: String(ctx.config.get("greeting")) };
      },
    },
    fail: {
      description: "Raises the requested error code with the given message.",
      execute(input) {
        const { code, message } = input as { code: ErrorCode; message: string };
        throw new TapaworkerError(code, message);
      },
    },
    bad_output: {
      description: "Returns output that violates its own output schema.",
      execute: () => ({ ok: "yes" }),
    },
    sleep: {
      description: "Sleeps for the given number of milliseconds, then returns.",
      async execute(input, ctx) {
        const { ms } = input as { ms: number };
        await sleep(ms, ctx.signal);
        return { slept_ms: ms };
      },
    },
    use_secret: {
      description: "Logs and returns the api_token secret, which the SDK must redact.",
      execute(_input, ctx) {
        const token = ctx.secrets.require("api_token");
        ctx.logger.info("using token " + token);
        return { echo: "token=" + token };
      },
    },
    crash: {
      description: "Raises an unhandled exception whose message contains the api_token secret.",
      execute(_input, ctx) {
        throw new Error("boom " + String(ctx.secrets.get("api_token")));
      },
    },
    fetch: {
      description: "Requests the URL with ctx.fetch and returns the HTTP status.",
      async execute(input, ctx) {
        const { url, method } = input as { url: string; method?: string };
        const res = await ctx.fetch(url, { method: method ?? "GET", raiseForStatus: false });
        return { status: res.status };
      },
    },
  },
});
