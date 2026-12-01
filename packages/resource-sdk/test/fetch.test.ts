import { describe, expect, it } from "vitest";
import { Resource, createGuardedFetch, hostAllowed, isTapaworkerError, retry, errorFromStatus } from "../src/index.js";
import { manifest, request } from "./helpers.js";

const ok = (status = 200, headers: Record<string, string> = {}) => new Response("{}", { status, headers });

describe("hostAllowed", () => {
  it("matches exact hosts and subdomain wildcards, not the apex", () => {
    expect(hostAllowed("api.example.com", ["api.example.com"])).toBe(true);
    expect(hostAllowed("a.b.example.net", ["*.example.net"])).toBe(true);
    expect(hostAllowed("example.net", ["*.example.net"])).toBe(false);
    expect(hostAllowed("evilexample.net", ["*.example.net"])).toBe(false);
  });
});

describe("ctx.fetch policy", () => {
  const sent: string[] = [];
  const base = async (u: string | URL | Request) => {
    sent.push(String(u));
    return ok();
  };
  const guarded = (perms: string[], env = "prod") =>
    createGuardedFetch({ allow: ["api.example.com", "*.example.net"], permissions: new Set(perms), env, traceId: "tr_9", fetch: base });

  const denied = async (p: Promise<unknown>) => {
    const err = await p.then(() => undefined, (e: unknown) => e);
    expect(isTapaworkerError(err) && err.code).toBe("PERMISSION_DENIED");
  };

  it("refuses hosts outside network.allow, http, credentials and write methods", async () => {
    sent.length = 0;
    await denied(guarded(["internet.read"])("https://evil.example.org/"));
    await denied(guarded(["internet.read"])("http://api.example.com/"));
    await denied(guarded(["internet.read"])("https://user:pw@api.example.com/"));
    await denied(guarded(["internet.read"])("https://api.example.com@evil.example.org/"));
    await denied(guarded(["internet.read"])("https://api.example.com/", { method: "POST" }));
    await denied(guarded([])("https://api.example.com/"));
    expect(sent).toEqual([]);
  });

  it("allows GET with internet.read and POST with internet.write", async () => {
    await expect(guarded(["internet.read"])("https://api.example.com/x")).resolves.toBeInstanceOf(Response);
    await expect(guarded(["internet.write"])("https://x.example.net/x", { method: "POST", body: "{}" })).resolves.toBeInstanceOf(Response);
  });

  it("allows http://localhost only in env local", async () => {
    await expect(guarded(["internet.read"], "local")("http://localhost:8080/")).resolves.toBeInstanceOf(Response);
    await denied(guarded(["internet.read"], "prod")("http://localhost:8080/"));
  });

  it("re-checks every redirect hop", async () => {
    let hop = 0;
    const redirecting = createGuardedFetch({
      allow: ["api.example.com"],
      permissions: new Set(["internet.read"]),
      fetch: async () => (hop++ === 0 ? ok(302, { location: "https://evil.example.org/steal" }) : ok()),
    });
    await denied(redirecting("https://api.example.com/start"));
    expect(hop).toBe(1);
  });

  it("maps HTTP errors unless raiseForStatus is false", async () => {
    const f = createGuardedFetch({ allow: ["api.example.com"], permissions: new Set(["internet.read"]), fetch: async () => ok(429) });
    const err = await f("https://api.example.com/").catch((e: unknown) => e);
    expect(isTapaworkerError(err) && err.code).toBe("RATE_LIMITED");
    expect((await f("https://api.example.com/", { raiseForStatus: false })).status).toBe(429);
    expect(errorFromStatus(503).retryable).toBe(true);
    expect(errorFromStatus(400).retryable).toBe(false);
    expect(errorFromStatus(403).code).toBe("UNAUTHORIZED");
  });

  it("turns connection failures into UPSTREAM_ERROR", async () => {
    const f = createGuardedFetch({ allow: ["api.example.com"], permissions: new Set(["internet.read"]), fetch: async () => { throw new TypeError("fetch failed"); } });
    const err = await f("https://api.example.com/").catch((e: unknown) => e);
    expect(isTapaworkerError(err) && err.code).toBe("UPSTREAM_ERROR");
  });
});

describe("ctx.fetch inside an action", () => {
  it("adds the trace header, counts usage and limits to declared permissions", async () => {
    const seen: Headers[] = [];
    const r = Resource.create({
      actions: {
        call: {
          description: "calls",
          permissions: ["internet.read"],
          async execute(_i, ctx) {
            await ctx.fetch("https://api.example.com/a");
            return { ok: true };
          },
        },
      },
    });
    const m = manifest({ network: { allow: ["api.example.com"] }, actions: [{ id: "call", permissions: ["internet.read"] }] });
    const fetch = async (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return ok();
    };
    const res = await r.invoke(request("call", {}, { permissions: ["internet.write"] }), { manifest: m, fetch });
    expect(res.status).toBe("ok");
    expect(res.usage).toEqual({ external_calls: 1 });
    expect(seen[0]!.get("x-tapaworker-trace-id")).toBe("tr_1");
  });
});

describe("retry", () => {
  it("retries retryable errors and gives up on others", async () => {
    let n = 0;
    await expect(retry(async () => { if (++n < 3) throw errorFromStatus(503); return "ok"; }, { minDelayMs: 1 })).resolves.toBe("ok");
    expect(n).toBe(3);
    n = 0;
    await expect(retry(async () => { n++; throw errorFromStatus(404); }, { minDelayMs: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(n).toBe(1);
  });
});
