import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

const reply = (temp: number, unit: string, wind: string) => ({
  json: {
    current: { time: "2026-12-01T10:00", temperature_2m: temp, wind_speed_10m: 12.5, weather_code: 61 },
    current_units: { temperature_2m: unit, wind_speed_10m: wind },
  },
});

test("returns the current weather (metric by default)", async () => {
  const fetch = createFakeFetch().get("https://api.open-meteo.com/v1/forecast*", reply(31.2, "°C", "km/h"));
  const out = await invokeOk(resource, "get_current_weather", { latitude: 19.076, longitude: 72.8777 }, { fetch });
  assert.deepEqual(out, {
    temperature: 31.2,
    temperature_unit: "°C",
    wind_speed: 12.5,
    wind_speed_unit: "km/h",
    weather_code: 61,
    conditions: "Light rain",
    observed_at: "2026-12-01T10:00",
  });
  assert.equal(fetch.calls.length, 1);
  const url = new URL(fetch.calls[0]!.url);
  assert.equal(url.searchParams.get("latitude"), "19.076");
  assert.equal(url.searchParams.get("temperature_unit"), null);
  assert.ok(fetch.calls[0]!.headers["x-tapaworker-trace-id"], "ctx.fetch adds the trace id");
});

test("imperial units come from the input or the default_units setting", async () => {
  const fetch = createFakeFetch().get("https://api.open-meteo.com/v1/forecast*", reply(88, "°F", "mp/h"));
  await invokeOk(resource, "get_current_weather", { latitude: 40.7, longitude: -74 }, { fetch, config: { default_units: "imperial" } });
  assert.equal(new URL(fetch.calls[0]!.url).searchParams.get("temperature_unit"), "fahrenheit");
});

test("upstream failures become UPSTREAM_ERROR after retries", async () => {
  const fetch = createFakeFetch().get("https://api.open-meteo.com/v1/forecast*", { status: 503, body: "busy" });
  const res = await invoke(resource, "get_current_weather", { latitude: 1, longitude: 1 }, { fetch });
  assert.equal(res.error?.code, "UPSTREAM_ERROR");
  assert.equal(res.error?.retryable, true);
  assert.equal(fetch.calls.length, 3);
});

test("invalid coordinates are rejected before any request", async () => {
  const fetch = createFakeFetch();
  const res = await invoke(resource, "get_current_weather", { latitude: 120, longitude: 0 }, { fetch });
  assert.equal(res.error?.code, "INVALID_INPUT");
  assert.equal(fetch.calls.length, 0);
});

test("without the internet.read grant the action is denied", async () => {
  const res = await invoke(resource, "get_current_weather", { latitude: 1, longitude: 1 }, { permissions: [] });
  assert.equal(res.error?.code, "PERMISSION_DENIED");
});
