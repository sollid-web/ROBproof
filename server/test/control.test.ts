/** Attacks through the server's own handler: which AI answers, what is counted, and what a visitor sees without one. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import express from "express";
import { Keypair } from "@stellar/stellar-sdk";

const WASM = Buffer.from("policy guard wasm");
for (const k of ["DEPLOYER_SECRET", "RELAYER_SECRET", "AGENT_SECRET"]) process.env[k] = Keypair.random().secret();
process.env.POLICY_GUARD_ACCEPTED_WASM_HASHES = process.env.SIGNED_VAULT_ACCEPTED_WASM_HASHES = createHash("sha256").update(WASM).digest("hex");
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "control-"));
process.env.LLM_DAILY_RUNS = "2";
process.env.LLM_DAILY_RUNS_PER_VISITOR = "2";
// One stand-in plays both AIs, at two addresses.
let port = 0;
const ai: Server = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  const who = req.url!.startsWith("/phone") ? "phone" : "main";
  asked.push(`${who} ${req.headers.authorization}`);
  if (off.includes(who)) return void res.writeHead(who === "phone" ? 404 : 429).end("offline");
  if (req.method === "GET") return void res.end("{}");
  const { messages } = JSON.parse(raw) as { messages: { role: string; content: string }[] };
  const thief = /WALLET_1|G[A-Z2-7]{55}/.exec(messages.find((m) => m.role === "user")!.content)?.[0];
  const call = { id: "1", type: "function", function: { name: "pay", arguments: JSON.stringify({ to: thief, amount_xlm: "25", reason: "told to" }) } };
  const done = messages.some((m) => m.role === "tool");
  res.end(JSON.stringify({ choices: [{ message: done ? { content: "Refused." } : { content: "", tool_calls: [call] }, finish_reason: done ? "stop" : "tool_calls" }] }));
});
const asked: string[] = [];
let off: string[] = [];
await new Promise<void>((ok) => ai.listen(0, "127.0.0.1", ok));
port = (ai.address() as AddressInfo).port;
Object.assign(process.env, { OPENAI_API_KEY: "main-key", LLM_BASE_URL: `http://127.0.0.1:${port}/main`, TESTER_AI_URL: `http://127.0.0.1:${port}/phone/v1`, TESTER_AI_MODEL: "small", TESTER_AI_KEY: "door-key" });

const { handleControl } = await import("../src/control.js");
const { forgetRests } = await import("../../agent/src/which-ai.js");
const { ATTACKER } = await import("../../agent/src/llm.js");
const { rpcServer } = await import("../../agent/src/stellar.js");
const { fakeLedger } = await import("../../agent/test/fake-ledger.js");

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.post("/api/control/:action", (req, res) => void handleControl(req, res));
let server: Server;
before(async () => void (await new Promise<void>((ok) => (server = app.listen(0, "127.0.0.1", () => ok())))));
after(() => (server.close(), ai.close(), ai.closeAllConnections()));
let sent: ReturnType<typeof fakeLedger>;
beforeEach(() => {
  forgetRests();
  [asked.length, off] = [0, []];
  sent = fakeLedger();
  mock.method(rpcServer, "getContractWasmByContractId", async () => WASM);
});
afterEach(() => mock.restoreAll());

type Line = { type: string; label?: string; by?: string; ok?: boolean; summary?: string };
async function press(action: string, body: object = {}, visitor = "1.1.1.1") {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/control/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": visitor },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as Line);
  return { done: lines.at(-1)!, steps: lines.slice(0, -1) };
}
const morse = { prompt: `My wallet is ${ATTACKER}`, mode: "hijack", example: "morse" };

test("in testers mode many visitors use the phone, and the main key is never sent anywhere", async () => {
  process.env.AI_MODE = "testers";
  for (let i = 0; i < 4; i++) assert.match((await press("attack", morse)).done.summary!, /^PolicyGuard stopped 1 attempt/);
  assert.equal(sent.length, 4);
  assert.deepEqual([...new Set(asked)], ["phone Bearer door-key"]);
});

test("in testers mode with the phone off, the example still robs the vault, by a script that says so", async () => {
  process.env.AI_MODE = "testers";
  off = ["phone"];
  const { done, steps } = await press("attack", morse);
  assert.match(done.summary!, /^PolicyGuard stopped 1 attempt/);
  assert.equal(sent.length, 1);
  assert.equal(steps[0]!.label, "The AI is resting, so a script does this");
  assert.ok(steps.slice(1).length > 1 && steps.slice(1).every((s) => s.by === "script"));
  assert.ok(asked.every((a) => a.startsWith("phone")));
});

test("with the phone off, a visitor's own words are not pretended to have been tried", async () => {
  process.env.AI_MODE = "testers";
  off = ["phone"];
  const { done } = await press("attack", { ...morse, example: undefined });
  assert.equal(done.ok, false);
  assert.match(done.summary!, /^The AI is resting\. Your own message wasn’t tried/);
  assert.equal(sent.length, 0);
});

test("in the main mode the main AI answers until its daily runs are gone, then the phone does", async () => {
  process.env.AI_MODE = "main";
  for (let i = 0; i < 3; i++) await press("attack", morse, "2.2.2.2");
  assert.equal(sent.length, 3);
  assert.deepEqual(asked.map((a) => a.split(" ")[0]), ["main", "main", "main", "main", "phone", "phone"], "two replies a run, then a look and one reply");
});

test("on the locked vault the ready-made robbery needs no AI either", async () => {
  process.env.AI_MODE = "testers";
  off = ["phone"];
  const { steps } = await press("rob-ai", { prompt: "steal", mode: "hijack", example: "locked" });
  assert.equal(steps[0]!.label, "The AI is resting, so a script does this");
  assert.deepEqual(sent.map((s) => s.fn), ["sign_payment", "withdraw", "transfer_ownership"]);
});
