import { test } from "node:test";
import assert from "node:assert/strict";
import { invokeOk } from "@tapaworker/testing";
import resource from "../src/index.js";

test("echo repeats the message", async () => {
  const out = await invokeOk(resource, "echo", { message: "hi", repeat: 2 }, { config: { greeting: "Hello" } });
  assert.deepEqual(out, { message: "hi hi", length: 5, greeting: "Hello" });
});
