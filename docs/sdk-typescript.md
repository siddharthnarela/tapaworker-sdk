# TypeScript SDK guide: `@tapaworker/resource-sdk`

```bash
npm install @tapaworker/resource-sdk
npm install --save-dev @tapaworker/testing @tapaworker/cli
```

Supported runtimes: Node.js 20 and 22 (`runtime.version: "20" | "22"`). The platform runs version 22. The SDK implements spec 1.12. Read [Concepts](concepts.md) first if you have not.

## A resource

The entry module (`runtime.entry`, usually `src/index.ts`) default-exports a `Resource`:

```ts
import { Resource, errors, z } from "@tapaworker/resource-sdk";

export default Resource.create({
  actions: {
    convert: {
      description: "Converts an amount between currencies at today's ECB rate.",
      permissions: ["internet.read"],
      input: z.object({ amount: z.number().positive(), from: z.string().length(3), to: z.string().length(3) }).strict(),
      output: z.object({ converted: z.number(), rate: z.number(), date: z.string() }),
      async execute(input, ctx) {
        const res = await ctx.fetch(`https://api.frankfurter.dev/v1/latest?base=${input.from}&symbols=${input.to}`);
        const body = (await res.json()) as { date: string; rates: Record<string, number> };
        const rate = body.rates[input.to];
        if (rate === undefined) throw errors.invalidInput(`Unsupported currency ${input.to}`);
        return { converted: input.amount * rate, rate, date: body.date };
      },
    },
  },
});
```

- **The manifest is canonical.** Every action in `tapaworker.resource.yaml` needs a handler with the same id, and every handler needs a manifest action. `tapaworker validate` and `tapaworker test` check both directions. A workflow's `run` action is the exception: the SDK runs its `steps`.
- `input` and `output` accept a Zod schema (recommended, so `input` is fully typed) or a plain JSON Schema object (wrap it with `jsonSchema<T>(...)` to get a type). The runner validates the input against the manifest's `input_schema` before your code runs, and the output against `output_schema` afterwards. A mismatch is `INVALID_INPUT` or `INVALID_OUTPUT`.
- `permissions` must match the manifest action's list.
- `execute` may be sync or async. Anything you throw that is not a `TapaworkerError` becomes `INTERNAL`, and its message is redacted.

## The context (`ctx`)

| Member | What it does |
|---|---|
| `ctx.invocationId`, `action`, `workspaceId`, `departmentId`, `workerId`, `unitId`, `taskId`, `callId`, `objectiveId`, `traceId` | Who is calling and why (from the request context) |
| `ctx.locale`, `ctx.timezone` | For formatting dates and money for the caller |
| `ctx.env` | `"local"`, `"staging"` or `"prod"` |
| `ctx.permissions` | Granted permissions (implied ones expanded), a `ReadonlySet` |
| `ctx.deadline`, `ctx.remainingMs()`, `ctx.signal` | Time budget. Pass `ctx.signal` to long-running work; it aborts at the deadline. |
| `ctx.config.get(key, fallback?)` / `.require(key)` / `.has(key)` | Non-secret configuration (manifest defaults applied). `require` throws `CONFIG_MISSING`. |
| `ctx.secrets.get(key)` / `.require(key)` / `.has(key)` | Secret configuration. Values are redacted from logs, errors and output automatically. |
| `ctx.logger.debug/info/warn/error(message, fields?)` | Structured logs, returned in the response and mirrored to stderr locally |
| `ctx.fetch(url, init?)` | HTTP restricted to `network.allow` and the action's `internet.*` permissions (below) |
| `ctx.knowledge.search(query, limitOrOptions?)` | Workspace knowledge base (needs `knowledge.read`); returns the hits |
| `ctx.knowledge.addDocument({ title, text, mime?, source_ref? })`, `.deleteDocument(id)` | Add to the knowledge base / remove a document you added (needs `knowledge.write`) |
| `ctx.crm.contacts.search({ email \| phone \| query, limit? })`, `.get(id)` | The workspace CRM (needs `crm.read`); `search` returns the contacts |
| `ctx.crm.contacts.upsert(records)`, `ctx.crm.notes.create({ contact_id, body })` | Write to the CRM (needs `crm.write`; counted against its limits) |
| `ctx.email.send({ to, subject, text, cc?, html?, reply_to? })` | Email, one copy per recipient (needs `email.send`); returns `{ sent, captured, message_ids }` |
| `ctx.calendar.availability({ start_date, end_date, time_zone? })` | Free slot start times (needs `calendar.read`) |
| `ctx.calendar.bookings.create({ start, attendee, notes? })`, `.cancel(uid, reason?)` | Book or cancel (needs `calendar.write`) |
| `ctx.resources.invoke(ref, action, input)` | Call another registry resource declared in `dependencies.resources`; returns its output (untrusted data) |
| `ctx.recordUsage({ cost_usd: 0.002 })` | Add to the response's `usage` |

## `ctx.fetch` rules

`ctx.fetch` has the same signature as the global `fetch`, plus one option, and enforces the [network policy](concepts.md#network-allowlist) before anything leaves the process:

- **https only.** Plain `http` is allowed only for `localhost` when `ctx.env` is `"local"`.
- **Allowlisted hosts only.** The host must match `network.allow`: an exact name, or `*.example.com` for subdomains (which does not match `example.com` itself).
- **Methods follow permissions.** `internet.read` allows `GET`, `HEAD` and `OPTIONS`; any other method needs `internet.write`.
- **No credentials in URLs.** A URL with `user:password@` is refused. Send credentials in headers.
- **Every redirect is re-checked** against the same rules, so an allowed host cannot bounce you somewhere else.
- **Errors are mapped.** By default (`raiseForStatus: true`), 401 and 403 throw `UNAUTHORIZED`, 404 `NOT_FOUND`, 429 `RATE_LIMITED`, 5xx `UPSTREAM_ERROR` (retryable), and other 4xx `UPSTREAM_ERROR` (not retryable). Connection failures are `UPSTREAM_ERROR`, and running past the deadline is `TIMEOUT`. Pass `{ raiseForStatus: false }` to inspect the response yourself, then call `errorFromStatus(res.status)` if you need to.
- It adds an `x-tapaworker-trace-id` header and counts `usage.external_calls`.

A refused request fails with `PERMISSION_DENIED`, and nothing is sent. Never call the global `fetch`, `http`, `axios` or similar: the [security checker](security.md) blocks them.

## Errors

```ts
import { errors, TapaworkerError, errorFromStatus } from "@tapaworker/resource-sdk";

throw errors.invalidInput("Unknown currency", { details: { field: "to" } });
throw errors.notFound("No such order");
throw errors.rateLimited("Slow down", { retryable: true });
throw new TapaworkerError("UPSTREAM_ERROR", "Provider is down", { retryable: true });
```

The codes are `INVALID_INPUT`, `INVALID_OUTPUT`, `PERMISSION_DENIED`, `CONFIG_MISSING`, `UNAUTHORIZED`, `NOT_FOUND`, `RATE_LIMITED`, `UPSTREAM_ERROR`, `TIMEOUT` and `INTERNAL` ([`spec/error-codes.yaml`](../spec/error-codes.yaml)). The platform retries only errors marked retryable, and only on idempotent actions.

Helpers: `retry(fn, options)` retries with backoff, and `withTimeout(promise, ms)` bounds a call.

## Configuration, secrets and auth

```yaml
configuration:
  required:
    - {key: api_key, description: "API key from Settings > API", secret: true}
  optional:
    - {key: units, description: "metric or imperial", default: metric}
auth: {type: api_key}
```

```ts
const key = ctx.secrets.require("api_key");          // secret: arrives in `secrets`
const units = ctx.config.get("units", "metric");      // non-secret: arrives in `config`
```

For `auth.type: oauth2`, the platform runs the OAuth flow, refreshes tokens, and injects the current access token as the secret **`oauth_access_token`**. Read it with `ctx.secrets.require("oauth_access_token")`, and do not declare it under `configuration`.

**Locally**, `tapaworker dev` and `tapaworker test` read non-secret values from `config.yaml` and secrets from `.env` in the project root, falling back to environment variables with the same names. Keep `.env` git-ignored (the templates do) and commit `config.example.yaml` and `.env.example` with placeholders only.

## Platform capabilities

`ctx.knowledge`, `ctx.crm`, `ctx.email`, `ctx.calendar` and `ctx.resources` call the platform gateway ([SPEC §3.4](../spec/SPEC.md#34-platform-gateway)). Every method first checks locally that the running action declares the permission and the workspace granted it; otherwise it throws `PERMISSION_DENIED` (`details.reason: "permission_not_granted"`) and sends nothing. Gateway errors arrive as `TapaworkerError` with the gateway's `code`, `retryable` and `details` unchanged, so you can branch on `details.reason`:

```ts
import { Resource, isTapaworkerError, z } from "@tapaworker/resource-sdk";

export default Resource.create({
  actions: {
    notify: {
      description: "Emails a CRM contact.",
      permissions: ["crm.read", "email.send"],
      input: z.object({ email: z.string().email() }),
      async execute({ email }, ctx) {
        const [contact] = await ctx.crm.contacts.search({ email });
        if (!contact) return { sent: 0 };
        try {
          const r = await ctx.email.send({ to: [email], subject: "Hello", text: `Hi ${contact.firstname ?? ""}` });
          return { sent: r.sent + r.captured };
        } catch (err) {
          // Over the per-call or daily limit: in a task the platform asks the workspace Owner, then re-runs.
          if (isTapaworkerError(err) && err.details?.reason === "approval_required") ctx.logger.warn("email limit reached");
          throw err;
        }
      },
    },
  },
});
```

Write methods accept `{ idempotencyKey }` as a last argument. By default the SDK derives one from the task (or trace) id, the op and the body, so a re-run of an approved task does not send the same email twice. `ctx.resources.invoke("crm-lookup", ...)` sends the range declared in `dependencies.resources` and refuses ids that are not declared (`details.reason: "dependency_not_declared"`).

The runtime wires the services in with `createGatewayServices({ url, proxyUrl, token })` (exported from `@tapaworker/resource-sdk` and `@tapaworker/resource-sdk/platform`); you never call it yourself. It talks to the egress proxy with `node:http` in absolute form, not through `fetch` or the global proxy dispatcher.

## Workflows

Declare `steps` in the manifest and implement only the helper actions. The SDK runs `action:<id>` steps in process, with their schemas and permissions enforced, and `resource@range#action` steps through `ctx.resources.invoke`. See [SPEC §2.7](../spec/SPEC.md) and the [workflow example](../examples/workflow/). The registry runs published workflows itself, step by step, and refuses `when` and `on_error: retry` in this release (`tapaworker publish` warns); `fail` and `continue` work.

## Testing

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invokeOk, invokeError } from "@tapaworker/testing";
import resource from "../src/index.js";

test("converts", async () => {
  const fetch = createFakeFetch().get("https://api.frankfurter.dev/v1/latest*", { json: { date: "2026-11-30", rates: { EUR: 0.9 } } });
  const out = await invokeOk<{ rate: number }>(resource, "convert", { amount: 10, from: "USD", to: "EUR" }, { fetch });
  assert.equal(out.rate, 0.9);
});
```

`invoke` runs the action exactly as the runner would, against the project's manifest (found from the current directory), with the permissions the manifest declares unless you pass `permissions`. For platform capabilities pass `{ platform: createFakePlatform({ contacts, slots, ... }) }` and assert on `platform.email.sent`, `platform.crm.notes` and so on. More in [Testing](testing.md).

## Bundling

`tapaworker build` bundles the entry and its dependencies into one ESM file (`code/index.mjs`) with esbuild, targeting `runtime.version`. Native addons are not supported. Keep dependencies small and pure JavaScript.
