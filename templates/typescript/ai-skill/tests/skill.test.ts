import { test } from "node:test";
import assert from "node:assert/strict";
import { invoke, invokeOk } from "@tapaworker/testing";
import resource, { classify } from "../src/index.js";

const knowledge = [
  { id: "kb_refunds", title: "Refund policy", text: "Refunds are processed within 5 to 7 business days of approval." },
  { id: "kb_login", title: "Login help", text: "Use Forgot password on the sign-in page; the link expires after 30 minutes." },
];

test("classify_intent picks the strongest intent", async () => {
  const out = await invokeOk(resource, "classify_intent", { message: "I want to cancel my subscription, the price went up" });
  assert.deepEqual(out, { intent: "cancellation", confidence: 0.67, matched: ["cancel", "subscription"] });
  assert.equal(classify("Can I book a demo?").intent, "sales");
  assert.equal(classify("hello there").intent, "other");
});

test("find_answer returns the best passage with sources", async () => {
  const out = await invokeOk<{ answer: string | null; sources: Array<{ id: string }> }>(resource, "find_answer", { question: "How long do refunds take?" }, { knowledge });
  assert.match(out.answer ?? "", /5 to 7 business days/);
  assert.equal(out.sources[0]?.id, "kb_refunds");
});

test("find_answer returns null instead of guessing", async () => {
  const out = await invokeOk(resource, "find_answer", { question: "Do you ship to Mars?", min_score: 0.5 }, { knowledge });
  assert.deepEqual(out, { answer: null, sources: [] });
});

test("find_answer needs knowledge.read", async () => {
  const res = await invoke(resource, "find_answer", { question: "refunds?" }, { knowledge, permissions: [] });
  assert.equal(res.error?.code, "PERMISSION_DENIED");
});
