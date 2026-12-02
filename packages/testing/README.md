# @tapaworker/testing

Test helpers for TapAworker resources.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

test("weather", async () => {
  const fetch = createFakeFetch().get("https://api.open-meteo.com/v1/forecast*", { json: { current: { temperature_2m: 31 } } });
  const out = await invokeOk(resource, "get_weather", { latitude: 19, longitude: 72 }, { fetch });
  assert.equal(out.temperature, 31);
});
```

- `invoke` / `invokeOk` / `invokeError` run actions in process with the project's manifest enforced (found by
  walking up from the working directory): permissions, network policy, config, schemas and timeouts.
- `createFakeFetch` (routes, recorded calls, own allow list), `mockContext`, `buildRequest`, knowledge and
  resource mocks.
- `createFakePlatform({ contacts, slots, knowledge, resources, safeMode, approved, limits, connected })` behind
  `ctx.crm`, `ctx.email`, `ctx.calendar`, `ctx.knowledge` and `ctx.resources` (pass `{ platform }` to `invoke`):
  `FakeCRM`, `FakeEmail`, `FakeCalendar`, `FakeKnowledgeBase`, `FakeResourceRegistry` views with the gateway's
  request rules, limits, safe mode and idempotent replay. `startFakeGateway({ platform })` serves the same fakes on a
  real socket that plays the egress proxy.
- `runPlatformConformance` / `runWorkflowTemplateConformance` run `spec/conformance/platform` and
  `spec/conformance/workflow/templates.json` (spec 1.1).
- `callRunner` talks to either language's runner; `runInvokeConformance` / `runManifestConformance` run
  `spec/conformance`.
- `customRunnerTarget(invoke)` runs the same conformance suite against **any** runner you can reach with an async
  function: a deployed AWS Lambda, a container, a remote sandbox. `invoke` receives the exact request text a local
  runner would read on stdin and returns the response text (or `{ stdout, stderr, exitCode }`); throwing or
  exceeding `timeoutMs` counts as a protocol failure.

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

Python harnesses can do the same with `tapaworker_testing.conformance`: `bundled_generic_fixtures()`,
`substitute(fixture["request"], manifest)` and `check_response(fixture["expect"], stdout, manifest, describe=...)`.
- `ReportBuilder` and `formatReport` produce the standard `tapaworker.test-report/1` report and its summary.
