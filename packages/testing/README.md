# TapAworker testing tools

**Test your TapAworker tools without calling real services.**

You built a tool with [`@tapaworker/resource-sdk`](https://www.npmjs.com/package/@tapaworker/resource-sdk). This package runs it in a test, with made-up web answers, contacts, emails and calendars. Nothing is really sent, and the platform's rules count as they do in production.

```bash
npm install --save-dev @tapaworker/testing
```

Projects made with `tapaworker create` already have it.

## Your first test

Put this in `tests/convert.test.ts`. It tests the currency converter from the [SDK's README](https://www.npmjs.com/package/@tapaworker/resource-sdk).

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invokeError, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

const web = () => createFakeFetch().get("https://api.frankfurter.dev/v1/latest*", { json: { date: "2026-12-01", rates: { INR: 90 } } });

test("converts dollars to rupees", async () => {
  const out = await invokeOk<{ converted: number }>(resource, "convert", { amount: 2, from: "USD", to: "INR" }, { fetch: web() });
  assert.equal(out.converted, 180);
});

test("says when a currency doesn't exist", async () => {
  const err = await invokeError(resource, "convert", { amount: 2, from: "USD", to: "XXX" }, { fetch: web() });
  assert.equal(err.code, "INVALID_INPUT");
});
```

Run it:

```bash
tapaworker test
```

This runs your tests together with TapAworker's own checks. `--skip-unit` leaves yours out.

## Run an action

| Function | Gives you |
|---|---|
| `invokeOk(resource, action, input, options)` | the answer. The test fails if the action failed |
| `invokeError(resource, action, input, options)` | the error. The test fails if the action worked |
| `invoke(resource, action, input, options)` | everything: status, answer, error, logs |

What you can put into `options`:

| Option | For |
|---|---|
| `fetch` | made-up web answers, from `createFakeFetch()` |
| `platform` | made-up contacts, emails, calendar and documents, from `createFakePlatform()` |
| `config`, `secrets` | settings and keys, for example `{ secrets: { api_key: "test" } }` |
| `permissions` | fewer permissions than the manifest asks for, to test a refusal |

**Give `fetch` in every test that uses the web.** Without it, the action calls the real service.

## Made-up web answers

```ts
const web = createFakeFetch()
  .get("https://api.example.com/orders/*", { json: { id: "42", status: "sent" } })
  .post("https://api.example.com/orders", { status: 503, body: "down" });
```

`*` at the end of an address stands for anything. `web.calls` lists every request your code made. An address that isn't in your manifest is refused here too.

## Made-up contacts, emails and bookings

```ts
import { createFakePlatform, invokeOk } from "@tapaworker/testing";

test("writes to the customer", async () => {
  const platform = createFakePlatform({ contacts: [{ id: "c_1", email: "asha@example.com", firstname: "Asha" }] });
  await invokeOk(resource, "send_follow_up", { email: "asha@example.com" }, { platform });
  assert.equal(platform.email.sent[0]?.to, "asha@example.com");
});
```

| Look at | To see |
|---|---|
| `platform.email.sent` | the emails your code sent |
| `platform.crm.contacts`, `platform.crm.notes` | what it changed in the contacts |
| `platform.calendar.bookings` | what it booked |
| `platform.knowledge.added` | the documents it added |

To see what happens when a business hasn't connected its contacts, use `createFakePlatform({ connected: { crm: false } })`. For too many emails at once, send to 21 people: the platform asks a person first.

## What is worth testing

- The normal case, once.
- Wrong input from a Worker: a clear error, not a crash.
- The service is down or slow.
- The business hasn't filled in a key yet.

## For people who build runners

The package also checks whether a runner follows the [specification](https://github.com/siddharthnarela/tapaworker-sdk/blob/main/spec/SPEC.md): `runInvokeConformance`, `runManifestConformance`, `runPlatformConformance`, `runWorkflowTemplateConformance`, and `startFakeGateway` for the platform's gateway on a real socket. You don't need these to test a tool.

`customRunnerTarget(invoke)` runs the conformance suite against **any** runner you can reach with an async function: a deployed AWS Lambda, a container, a remote sandbox. `invoke` receives the exact request text a local runner would read on stdin and returns the response text (or `{ stdout, stderr, exitCode }`); throwing or exceeding `timeoutMs` counts as a protocol failure.

```ts
import { callRunner, customRunnerTarget, runInvokeConformance } from "@tapaworker/testing";

const target = customRunnerTarget(async (requestText) => {
  const res = await lambda.send(new InvokeCommand({ FunctionName, Payload: envelope(requestText) }));
  return new TextDecoder().decode(res.Payload);
}, { name: "lambda candidate", timeoutMs: 35_000 });

const described = await callRunner(target, { protocol: "tapaworker.describe/1" });
const results = await runInvokeConformance(target, (described.response as { manifest: never }).manifest);
const failed = results.filter((r) => r.status === "failed");
```

## More

[Testing guide](https://forge.tapaworker.in/docs/testing) · [TypeScript guide](https://forge.tapaworker.in/docs/sdk-typescript) · [Issues](https://github.com/siddharthnarela/tapaworker-sdk/issues) · License: Apache-2.0
