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
- `callRunner` talks to either language's runner; `runInvokeConformance` / `runManifestConformance` run
  `spec/conformance`.
- `ReportBuilder` and `formatReport` produce the standard `tapaworker.test-report/1` report and its summary.
