/**
 * A fake platform gateway over a real socket: it plays the egress proxy, so `createGatewayServices` (and the Python
 * `gateway_services`) talk to it exactly as they talk to the platform. It accepts only
 * `POST http://platform.internal/v1/<op>` in absolute form with the right `Proxy-Authorization`, records every request
 * and answers from a FakePlatform (or a canned `respond` hook).
 *
 * ```ts
 * const gw = await startFakeGateway({ platform: createFakePlatform({ contacts: [...] }) });
 * const services = createGatewayServices({ url: gw.url, proxyUrl: gw.proxyUrl, token: gw.token });
 * ...
 * await gw.close();
 * ```
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  FakePlatform,
  GATEWAY_STATUS_FOR_CODE,
  MAX_GATEWAY_BODY_BYTES,
  PLATFORM_BASE_URL,
  createGatewayServices,
  isTapaworkerError,
  type PlatformServices,
} from "@tapaworker/resource-sdk";
import { isFakePlatformKit, type FakePlatformKit } from "./fakes.js";

export interface RecordedGatewayRequest {
  method: string;
  /** The request target as sent (absolute form: http://platform.internal/v1/<op>). */
  target: string;
  /** The op path after /v1/ ("crm/contacts/search"), or "" when the target is not a gateway URL. */
  op: string;
  headers: IncomingHttpHeaders;
  /** The raw body text. */
  text: string;
  /** The parsed JSON body (undefined if it is not JSON). */
  body: unknown;
}

export interface CannedResponse {
  status: number;
  /** JSON body. */
  body?: unknown;
  /** Raw text body (instead of `body`). */
  raw?: string;
  content_type?: string;
}

export interface FakeGatewayOptions {
  /** Answer ops from this fake (default: a new empty FakePlatform). */
  platform?: FakePlatform | FakePlatformKit;
  /** The egress token the "proxy" accepts (default "tok_fake_gateway"). */
  token?: string;
  /** Answer a request yourself; return undefined to fall through to the platform. */
  respond?: (request: RecordedGatewayRequest) => CannedResponse | undefined | Promise<CannedResponse | undefined>;
}

export interface FakeGateway {
  /** The gateway base URL to pass as `url` (http://platform.internal/v1). */
  url: string;
  /** The proxy URL to pass as `proxyUrl` (http://127.0.0.1:<port>). */
  proxyUrl: string;
  token: string;
  platform: FakePlatform;
  /** Every request the proxy received, in order. */
  requests: RecordedGatewayRequest[];
  /** createGatewayServices over this fake gateway. */
  services(): Required<PlatformServices>;
  close(): Promise<void>;
}

const PREFIX = `${PLATFORM_BASE_URL}/`;

/** Start the fake gateway on 127.0.0.1 (a random free port). */
export async function startFakeGateway(options: FakeGatewayOptions = {}): Promise<FakeGateway> {
  const platform = isFakePlatformKit(options.platform) ? options.platform.platform : (options.platform ?? new FakePlatform());
  const token = options.token ?? "tok_fake_gateway";
  const expectedAuth = `Basic ${Buffer.from(`tw:${token}`, "utf8").toString("base64")}`;
  const requests: RecordedGatewayRequest[] = [];

  const server: Server = createServer((req, res) => {
    const send = (status: number, body: unknown, raw?: string, type = "application/json") => {
      const text = raw ?? JSON.stringify(body);
      res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(text), connection: "close" });
      res.end(text);
    };
    const target = req.url ?? "";
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_GATEWAY_BODY_BYTES) tooLarge = true;
      else chunks.push(c);
    });
    req.on("end", async () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
      const record: RecordedGatewayRequest = {
        method: req.method ?? "",
        target,
        op: target.startsWith(PREFIX) ? target.slice(PREFIX.length) : "",
        headers: req.headers,
        text,
        body,
      };
      requests.push(record);
      // The proxy's own checks (egress/platform.py): absolute form, POST, token, Content-Length, size.
      if (!target.startsWith(PREFIX) || req.method === "CONNECT") return send(403, undefined, "Forbidden", "text/plain");
      if (req.method !== "POST") return send(405, undefined, "Method Not Allowed", "text/plain");
      if (req.headers["proxy-authorization"] !== expectedAuth) return send(407, undefined, "Proxy Authentication Required", "text/plain");
      if (req.headers["transfer-encoding"] || req.headers["content-length"] === undefined) return send(411, undefined, "Length Required", "text/plain");
      if (tooLarge) return send(413, undefined, "Payload Too Large", "text/plain");
      try {
        const canned = options.respond ? await options.respond(record) : undefined;
        if (canned) return send(canned.status, canned.body, canned.raw, canned.content_type ?? "application/json");
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return send(400, { ok: false, error: { code: "INVALID_INPUT", message: "The body must be a JSON object", retryable: false } });
        }
        const key = req.headers["idempotency-key"];
        const data = await platform.handle(record.op, body as Record<string, unknown>, typeof key === "string" ? { idempotencyKey: key } : {});
        const b = body as { to?: unknown[]; cc?: unknown[]; records?: unknown[] };
        const counted =
          record.op === "email/send" ? (b.to?.length ?? 0) + (b.cc?.length ?? 0) : record.op === "crm/contacts/upsert" ? (b.records?.length ?? 0) : record.op === "crm/notes" ? 1 : 0;
        send(200, { ok: true, data, usage: { cost_usd: 0, counted } });
      } catch (err) {
        if (isTapaworkerError(err)) {
          const status = GATEWAY_STATUS_FOR_CODE[err.code] ?? 500;
          send(status, { ok: false, error: { code: err.code, message: err.message, retryable: err.retryable, ...(err.details ? { details: err.details } : {}) } });
        } else {
          send(500, { ok: false, error: { code: "INTERNAL", message: "fake gateway failure", retryable: false } });
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const proxyUrl = `http://127.0.0.1:${port}`;
  return {
    url: PLATFORM_BASE_URL,
    proxyUrl,
    token,
    platform,
    requests,
    services: () => createGatewayServices({ url: PLATFORM_BASE_URL, proxyUrl, token }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
