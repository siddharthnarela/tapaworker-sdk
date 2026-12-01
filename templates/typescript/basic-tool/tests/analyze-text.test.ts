import { test } from "node:test";
import assert from "node:assert/strict";
import { invoke, invokeOk } from "@tapaworker/testing";
import resource, { analyzeText } from "../src/index.js";

test("analyze_text counts words, sentences and frequent words", async () => {
  const out = await invokeOk(resource, "analyze_text", { text: "Workers read fast. Workers write fast too!", top: 2 });
  assert.deepEqual(out, {
    words: 7,
    sentences: 2,
    characters: 42,
    reading_time_seconds: 2.1,
    top_words: [
      { word: "workers", count: 2 },
      { word: "fast", count: 2 },
    ],
  });
});

test("analyze_text applies the default for top", async () => {
  const out = await invokeOk<{ top_words: unknown[] }>(resource, "analyze_text", { text: "a b c d e f g" });
  assert.equal(out.top_words.length, 5);
});

test("analyze_text rejects empty text and unknown fields", async () => {
  const empty = await invoke(resource, "analyze_text", { text: "" });
  assert.equal(empty.status, "error");
  assert.equal(empty.error?.code, "INVALID_INPUT");
  const extra = await invoke(resource, "analyze_text", { text: "hi", colour: "blue" });
  assert.equal(extra.error?.code, "INVALID_INPUT");
});

test("analyzeText handles apostrophes and unicode", () => {
  const r = analyzeText("Don’t stop. Café is open!", 3);
  assert.equal(r.words, 5);
  assert.equal(r.sentences, 2);
});
