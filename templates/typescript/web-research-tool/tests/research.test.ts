import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeFetch, invoke, invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";
import { htmlToText } from "../src/html.js";

test("search returns titles, URLs and clean snippets", async () => {
  const fetch = createFakeFetch().get("https://en.wikipedia.org/w/api.php*", {
    json: { query: { search: [{ title: "Solar power in India", snippet: 'India has <span class="searchmatch">solar</span> &amp; wind' }] } },
  });
  const out = await invokeOk<{ results: Array<{ title: string; url: string; snippet: string }> }>(resource, "search", { query: "solar power", limit: 1 }, { fetch });
  assert.deepEqual(out.results, [
    { title: "Solar power in India", url: "https://en.wikipedia.org/wiki/Solar_power_in_India", snippet: "India has solar & wind" },
  ]);
  assert.equal(new URL(fetch.calls[0]!.url).searchParams.get("srlimit"), "1");
});

test("the language setting picks the Wikipedia edition", async () => {
  const fetch = createFakeFetch().get("https://hi.wikipedia.org/w/api.php*", { json: { query: { search: [] } } });
  await invokeOk(resource, "search", { query: "सौर ऊर्जा" }, { fetch, config: { language: "hi" } });
  assert.equal(new URL(fetch.calls[0]!.url).hostname, "hi.wikipedia.org");
});

test("read_page returns clean, truncated text", async () => {
  const html = "<html><head><title>X</title><style>.a{}</style></head><body><h1>Solar power</h1><p>First &amp; second.</p><script>alert(1)</script><p>" + "word ".repeat(100) + "</p></body></html>";
  const fetch = createFakeFetch().get("https://en.wikipedia.org/wiki/Solar_power", { body: html, headers: { "content-type": "text/html" } });
  const out = await invokeOk<{ title: string; text: string; truncated: boolean; characters: number }>(resource, "read_page", { url: "https://en.wikipedia.org/wiki/Solar_power", max_chars: 200 }, { fetch });
  assert.equal(out.title, "Solar power");
  assert.ok(out.text.startsWith("Solar power\nFirst & second."));
  assert.ok(!out.text.includes("alert"));
  assert.equal(out.truncated, true);
  assert.equal(out.characters, 200);
});

test("read_page refuses URLs outside Wikipedia before fetching", async () => {
  const fetch = createFakeFetch();
  const res = await invoke(resource, "read_page", { url: "https://evil.example.com/page" }, { fetch });
  assert.equal(res.error?.code, "INVALID_INPUT");
  assert.equal(fetch.calls.length, 0);
});

test("missing pages map to NOT_FOUND", async () => {
  const fetch = createFakeFetch().get("https://en.wikipedia.org/wiki/Nope", { status: 404, body: "" });
  const res = await invoke(resource, "read_page", { url: "https://en.wikipedia.org/wiki/Nope" }, { fetch });
  assert.equal(res.error?.code, "NOT_FOUND");
});

test("htmlToText drops comments and decodes entities", () => {
  assert.equal(htmlToText("<p>a<!-- hidden -->&#8212;b</p>"), "a —b");
});
