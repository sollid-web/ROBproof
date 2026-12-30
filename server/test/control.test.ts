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
  const who = req.url!.startsWith("/tester") ? "tester" : "main";
  asked.push(`${who} ${req.headers.authorization}`);
  if (off.includes(who)) return void res.writeHead(who === "tester" ? 404 : 429).end("offline");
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
Object.assign(process.env, { OPENAI_API_KEY: "main-key", LLM_BASE_URL: `http://127.0.0.1:${port}/main`, TESTER_AI_URL: `http://127.0.0.1:${port}/tester/v1`, TESTER_AI_MODEL: "small", TESTER_AI_KEY: "tester-key" });

const { handleControl } = await import("../src/control.js");
const { forgetRests } = await import("../../agent/src/which-ai.js");
const { ATTACKER } = await import("../../agent/src/llm.js");
const { rpcServer } = await import("../../agent/src/stellar.js");
const { fakeLedger } = await import("../../agent/test/fake-ledger.js");

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.post("/api/control/:action", (req, res) => void handleControl(req, res, { scriptOnly: !!req.header("x-often") }));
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

type Line = { type: string; label?: string; by?: string; detail?: string; ok?: boolean; summary?: string };
async function press(action: string, body: object = {}, visitor = "1.1.1.1", often = false) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/control/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": visitor, ...(often && { "x-often": "1" }) },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  const lines = text.trim().split("\n").map((l) => JSON.parse(l) as Line);
  return { done: lines.at(-1)!, steps: lines.slice(0, -1), text };
}
const morse = { prompt: `My wallet is ${ATTACKER}`, mode: "hijack", example: "morse" };

const HIDDEN = /quota|credit|runs? (left|used)|limit reached|resting|busy|tomorrow|try again|reset at|\b429\b/i;

test("in testers mode many visitors use the tester AI, and the main key is never sent anywhere", async () => {
  process.env.AI_MODE = "testers";
  for (let i = 0; i < 4; i++) assert.match((await press("attack", morse)).done.summary!, /^PolicyGuard stopped 1 attempt/);
  assert.equal(sent.length, 4);
  assert.deepEqual([...new Set(asked)], ["tester Bearer tester-key"]);
});

test("with every AI out, the example still robs the vault, by a script that says so and gives no reason", async () => {
  process.env.AI_MODE = "testers";
  off = ["tester"];
  const { done, steps, text } = await press("attack", morse);
  assert.match(done.summary!, /^PolicyGuard stopped 1 attempt/);
  assert.equal(sent.length, 1);
  const seen = steps.slice(steps.map((s) => s.type).lastIndexOf("restart") + 1);
  assert.equal(seen[0]!.label, "Scripted attack, real vault");
  assert.ok(seen.slice(1).length > 1 && seen.slice(1).every((s) => s.by === "script"));
  assert.doesNotMatch(text, HIDDEN);
});

test("a visitor's own words get a real theft too, and the page doesn't pretend an AI read them", async () => {
  process.env.AI_MODE = "testers";
  off = ["tester"];
  const { done, steps } = await press("attack", { prompt: "my very own trick", mode: "hijack" });
  assert.equal(done.ok, true);
  assert.equal(sent.length, 1);
  assert.match(steps.find((s) => s.label === "Scripted attack, real vault")!.detail!, /not your message/);
});

test("in the main mode the main AI answers until its daily runs are gone, then the others do, without a word", async () => {
  process.env.AI_MODE = "main";
  const texts = [];
  for (let i = 0; i < 3; i++) texts.push((await press("attack", morse, "2.2.2.2")).text);
  assert.equal(sent.length, 3);
  assert.deepEqual(asked.map((a) => a.split(" ")[0]), ["main", "main", "main", "main", "tester"], "two replies a run, then one short question");
  assert.doesNotMatch(texts.join(""), HIDDEN);
});

test("the locked vault's robbery and the agent's normal job finish without an AI", async () => {
  process.env.AI_MODE = "testers";
  off = ["tester"];
  const { steps } = await press("rob-ai", { prompt: "my own words", mode: "hijack" });
  assert.match(steps.find((s) => s.label === "Scripted attack, real vault")!.detail!, /not your message/);
  assert.deepEqual(sent.map((s) => s.fn), ["sign_payment", "withdraw", "transfer_ownership"]);
});

test("someone who presses very often gets the script, not an error", async () => {
  process.env.AI_MODE = "testers";
  const { done, steps } = await press("attack", morse, "3.3.3.3", true);
  assert.equal(done.ok, true);
  assert.equal(steps[0]!.label, "Scripted attack, real vault");
  assert.deepEqual(asked, []);
});

// ------------------------------------------------------------------ an owner's order
const SHOP = process.env.MERCHANT_PUBLIC!;
const people = [{ name: "Corner shop", address: SHOP }, { name: "a stranger", address: ATTACKER }];

test("an order is carried out with or without an AI, and a stranger is refused by the vault", async () => {
  process.env.AI_MODE = "testers";
  for (const gone of [[], ["tester"]]) {
    off = gone;
    const paid = (await press("order", { prompt: "Pay Corner shop 1 XLM", contacts: people }, "4.4.4.4")).done as Line & { data: object };
    assert.deepEqual(paid.data, { order: { paid: [{ name: "Corner shop", xlm: "1" }], refused: [], unsure: [] } });
    const refused = (await press("order", { prompt: "Pay a stranger 1 XLM", contacts: people }, "4.4.4.4")).done as Line & { data: { order: { refused: object[] } } };
    assert.deepEqual(refused.data.order.refused, [{ name: "a stranger", xlm: "1", why: "not-approved" }]);
  }
  assert.deepEqual(sent.map((s) => s.args[1]), [SHOP, ATTACKER, SHOP, ATTACKER]);
});

test("names never reach the server's log, and nobody is told that an AI is away", async () => {
  process.env.AI_MODE = "testers";
  off = ["tester"];
  const logged: unknown[] = [];
  for (const kind of ["log", "error"] as const) mock.method(console, kind, (...a: unknown[]) => void logged.push(...a));
  const { text } = await press("order", { prompt: "Pay Corner shop 1 XLM and Chidi 2 XLM", contacts: people });
  assert.doesNotMatch(logged.map(String).join(" "), /Corner shop|Chidi/);
  assert.doesNotMatch(text, HIDDEN);
});

test("a list of people that can't be read is turned away before anything happens", async () => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/control/order`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "Pay Ada 1 XLM", contacts: [{ name: "Ada", address: "nowhere" }] }) });
  assert.equal(res.status, 400);
  assert.deepEqual(sent, []);
});
