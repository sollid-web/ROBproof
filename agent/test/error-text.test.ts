import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

process.env.AGENT_SECRET ??= Keypair.random().secret();
const { errorText } = await import("../src/stellar.js");

test("a busy Stellar server is reported in words, not as [object Object]", () => {
  assert.equal(errorText({ code: -32004, message: "preflight queue full; retry later" }), "preflight queue full; retry later");
  assert.equal(errorText(new Error("fetch failed")), "fetch failed");
  assert.equal(errorText("stopped"), "stopped");
  assert.equal(errorText(null), "null");
});
