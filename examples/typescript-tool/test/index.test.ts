// Run by `tapaworker test` (node:test). Uses a fake fetch: no network unless TAPAWORKER_LIVE=1.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeFetch, invoke, invokeError, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

const RATES = "https://api.frankfurter.dev/v1/latest*";

describe("convert", () => {
  it("converts at the reference rate", async () => {
    const fetch = createFakeFetch().get(RATES, { json: { amount: 1, base: "USD", date: "2026-11-30", rates: { EUR: 0.91794 } } });
    const out = await invokeOk(resource, "convert", { amount: 100, from: "USD", to: "EUR" }, { fetch });
    assert.deepEqual(out, { amount: 100, from: "USD", to: "EUR", rate: 0.91794, converted: 91.79, date: "2026-11-30" });
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0]!.url, "https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR");
  });

  it("uses the default_base setting when from is omitted", async () => {
    const fetch = createFakeFetch().get(RATES, { json: { amount: 1, base: "GBP", date: "2026-11-30", rates: { INR: 116.2 } } });
    const out = await invokeOk<{ from: string }>(resource, "convert", { amount: 2, to: "INR" }, { fetch, config: { default_base: "GBP" } });
    assert.equal(out.from, "GBP");
    assert.match(fetch.calls[0]!.url, /base=GBP/);
  });

  it("needs no network call for the same currency", async () => {
    const fetch = createFakeFetch();
    const out = await invokeOk<{ converted: number }>(resource, "convert", { amount: 5, from: "EUR", to: "EUR" }, { fetch });
    assert.equal(out.converted, 5);
    assert.equal(fetch.calls.length, 0);
  });

  it("turns an unknown currency into INVALID_INPUT", async () => {
    const fetch = createFakeFetch().get(RATES, { status: 404, json: { message: "not found" } });
    const err = await invokeError(resource, "convert", { amount: 1, from: "XXX", to: "EUR" }, { fetch });
    assert.equal(err.code, "INVALID_INPUT");
  });

  it("reports upstream outages as retryable", async () => {
    const fetch = createFakeFetch().get(RATES, { status: 503, body: "down" });
    const err = await invokeError(resource, "convert", { amount: 1, from: "USD", to: "EUR" }, { fetch });
    assert.equal(err.code, "UPSTREAM_ERROR");
    assert.equal(err.retryable, true);
  });

  it("rejects malformed input before calling the API", async () => {
    const fetch = createFakeFetch();
    assert.equal((await invokeError(resource, "convert", { amount: -1, to: "EUR" }, { fetch })).code, "INVALID_INPUT");
    assert.equal((await invokeError(resource, "convert", { amount: 1, to: "euro" }, { fetch })).code, "INVALID_INPUT");
    assert.equal(fetch.calls.length, 0);
  });

  it("is denied without internet.read", async () => {
    const res = await invoke(resource, "convert", { amount: 1, to: "EUR" }, { permissions: [], fetch: createFakeFetch() });
    assert.equal(res.error?.code, "PERMISSION_DENIED");
  });
});

describe("list_currencies", () => {
  it("lists codes and names", async () => {
    const fetch = createFakeFetch().get("https://api.frankfurter.dev/v1/currencies", { json: { EUR: "Euro", INR: "Indian Rupee" } });
    const out = await invokeOk(resource, "list_currencies", {}, { fetch });
    assert.deepEqual(out, { currencies: [{ code: "EUR", name: "Euro" }, { code: "INR", name: "Indian Rupee" }] });
  });
});

describe("live API", { skip: process.env.TAPAWORKER_LIVE !== "1" && "set TAPAWORKER_LIVE=1 to call the real API" }, () => {
  it("converts USD to EUR", async () => {
    const out = await invokeOk<{ rate: number }>(resource, "convert", { amount: 10, from: "USD", to: "EUR" });
    assert.ok(out.rate > 0);
  });
});
