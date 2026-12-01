/**
 * A fake `fetch` for tests: routes requests to canned responses and records every call.
 * Pass it as `fetch` to `invoke()`; ctx.fetch still enforces network.allow and permissions before it is called.
 */
import { hostAllowed, type FetchLike } from "@tapaworker/resource-sdk";

export type RouteMatcher = string | RegExp | ((url: URL, init: RequestInit) => boolean);

export type RouteReply =
  | Response
  | { status?: number; json?: unknown; body?: string; headers?: Record<string, string> }
  | ((url: URL, init: RequestInit) => Response | Promise<Response> | { status?: number; json?: unknown; body?: string; headers?: Record<string, string> });

export interface FakeRoute {
  /** HTTP method (default: any). */
  method?: string;
  /** Exact URL, URL prefix ending in "*", RegExp, or predicate. */
  url: RouteMatcher;
  reply: RouteReply;
  /** Reply at most this many times (default unlimited). */
  times?: number;
}

export interface RecordedCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export interface FakeFetch extends FetchLike {
  calls: RecordedCall[];
  /** Add a route. */
  on(route: FakeRoute): FakeFetch;
  /** Shorthand: `fake.get("https://api.example.com/x", { json: {...} })`. */
  get(url: RouteMatcher, reply: RouteReply): FakeFetch;
  post(url: RouteMatcher, reply: RouteReply): FakeFetch;
  reset(): void;
}

export interface FakeFetchOptions {
  /**
   * Hosts this fake will answer for (same syntax as network.allow). Requests elsewhere fail loudly.
   * Useful when using the fake outside ctx.fetch; ctx.fetch enforces the manifest's list anyway.
   */
  allow?: string[];
  /** What to do when no route matches: throw (default) or reply 404. */
  onUnmatched?: "throw" | "404";
}

function matches(m: RouteMatcher, url: URL, init: RequestInit): boolean {
  if (typeof m === "function") return m(url, init);
  if (m instanceof RegExp) return m.test(url.toString());
  if (m.endsWith("*")) return url.toString().startsWith(m.slice(0, -1));
  return url.toString() === m || url.toString() === new URL(m).toString();
}

async function toResponse(reply: RouteReply, url: URL, init: RequestInit): Promise<Response> {
  const r = typeof reply === "function" ? await reply(url, init) : reply;
  if (r instanceof Response) return r;
  const headers = new Headers(r.headers ?? {});
  if (r.json !== undefined) {
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers });
  }
  return new Response(r.body ?? "", { status: r.status ?? 200, headers });
}

export function createFakeFetch(routes: FakeRoute[] = [], options: FakeFetchOptions = {}): FakeFetch {
  const table = routes.map((r) => ({ ...r, used: 0 }));
  const calls: RecordedCall[] = [];
  const fake = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    calls.push({ method, url: url.toString(), headers, body: typeof init.body === "string" ? init.body : undefined });
    if (options.allow && !hostAllowed(url.hostname, options.allow)) {
      throw new Error(`Fake fetch: ${url.hostname} is not in the allow list (${options.allow.join(", ")})`);
    }
    const route = table.find(
      (r) => (!r.method || r.method.toUpperCase() === method) && matches(r.url, url, init) && (r.times === undefined || r.used < r.times),
    );
    if (!route) {
      if (options.onUnmatched === "404") return new Response("not found", { status: 404 });
      throw new Error(`Fake fetch: no route for ${method} ${url.toString()}`);
    }
    route.used++;
    return toResponse(route.reply, url, init);
  }) as FakeFetch;
  fake.calls = calls;
  fake.on = (route) => {
    table.push({ ...route, used: 0 });
    return fake;
  };
  fake.get = (url, reply) => fake.on({ method: "GET", url, reply });
  fake.post = (url, reply) => fake.on({ method: "POST", url, reply });
  fake.reset = () => {
    calls.length = 0;
    table.forEach((r) => (r.used = 0));
  };
  return fake;
}
