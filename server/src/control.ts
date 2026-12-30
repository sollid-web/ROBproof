/**
 * Server-bridged agent bench: runs agent workflows on Testnet and streams each
 * step to the browser as NDJSON. One run at a time (the agent has a single
 * sequence number). Anyone can run it on the two demo vaults; any other vault
 * needs its owner. Results go only to whoever started the run.
 */
import type { Request, Response } from "express";
import { Address, contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  AGENT,
  buySignal,
  cooldownAttack,
  getPolicy,
  overspendAttack,
  payeeAttack,
  replayAttack,
  stealAttack,
  type Emit,
  type Outcome,
} from "../../agent/src/core.js";
import { clientOf, llmConfigured, LlmUnavailable, MAX_PROMPT_CHARS, runAgent, type AttackMode } from "../../agent/src/llm.js";
import { agentName, pickAis } from "../../agent/src/models.js";
import { parseContacts, runOrder, scriptedOrder, type Contact } from "../../agent/src/order.js";
import { isExample, scriptedAttack } from "../../agent/src/script.js";
import { robWithAi } from "../../agent/src/signed-llm.js";
import { runWithAi, type AiRun } from "../../agent/src/which-ai.js";
import {
  DEMO_VAULT,
  errorText,
  MAX_FEE,
  NETWORK_PASSPHRASE,
  payArgs,
  prepareCall,
  QUOTE_TOKEN,
  read,
  REFLECTOR,
  ROUTER,
  RPC_URL,
  Sequencer,
  submit,
  TOKEN,
  warmProbe,
} from "../../agent/src/stellar.js";
import { nextVaultSalt } from "./accounts.js";
import {
  DEFAULT_POLICY,
  LLM_DAILY_RUNS,
  LLM_DAILY_RUNS_PER_VISITOR,
  MAX_QUEUE,
  MERCHANT,
  ownerKp,
  POLICY_GUARD_BUILDS,
  POLICY_GUARD_WASM_HASH,
  relayerKp,
  SIGNED_DEMO_VAULT,
  SIGNED_VAULT_BUILDS,
  SIGNED_VAULT_WASM_HASH,
} from "./config.js";
import { signedInAs } from "./ownerProof.js";
import { isPolicyGuard, lastUsedPayment } from "./paywall.js";
import { prepareSignedDemo, SIGNED_ACTIONS } from "./signed.js";

// ---------------------------------------------------------------- mutex
let queue: Promise<unknown> = Promise.resolve();
let busy = false;
let waiting = 0;
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  waiting++;
  const run = queue.then(async () => {
    waiting--;
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---------------------------------------------------------------- owner reset (demo vault only)
export async function resetDemoSession(emit: Emit, vault = DEMO_VAULT): Promise<Outcome> {
  const txHashes: Record<string, string> = {};
  const seq = await Sequencer.load(ownerKp.publicKey());
  const bal = (await read(TOKEN, "balance", [new Address(vault).toScVal()], AGENT)) as bigint;
  if (bal < 15n * 10_000_000n) {
    emit({ id: "topup", label: "Top up demo vault", status: "running" });
    const amount = 25n * 10_000_000n - bal;
    const r = await submit(
      await prepareCall(ownerKp, seq, TOKEN, "transfer", [
        new Address(ownerKp.publicKey()).toScVal(),
        new Address(vault).toScVal(),
        nativeToScVal(amount, { type: "i128" }),
      ]),
    );
    txHashes.topUp = r.hash;
    emit({ id: "topup", label: "Top up demo vault", status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: `+${Number(amount) / 1e7} XLM` });
  }
  const label = "Owner set_policy(agent, 5 XLM, 10 000 ms, payees = [merchant])";
  emit({ id: "reset", label, status: "running" });
  const r = await submit(
    await prepareCall(ownerKp, seq, vault, "set_policy", [
      new Address(AGENT).toScVal(),
      nativeToScVal(DEFAULT_POLICY.maxSpend, { type: "i128" }),
      nativeToScVal(DEFAULT_POLICY.cooldownMs, { type: "u64" }),
      xdr.ScVal.scvVec([new Address(MERCHANT).toScVal()]),
    ]),
  );
  txHashes.setPolicy = r.hash;
  emit({ id: "reset", label, status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: "fresh session: spent = 0, only the x402 merchant is payable" });
  return { ok: r.status === "SUCCESS", summary: "Demo session reset by demo owner", txHashes };
}

/** A public demo must never be stuck on a spent budget: renew the session when it runs low. */
const MIN_SESSION_BUDGET = 3n * 10_000_000n;
async function ensureDemoSession(emit: Emit) {
  const p = await getPolicy(DEMO_VAULT);
  if (p && p.max_spend - p.spent >= MIN_SESSION_BUDGET) return;
  emit({ id: "auto-reset", label: "Demo budget is low: the owner renews the session first", status: "info" });
  const r = await resetDemoSession(emit);
  if (!r.ok) throw new Error("could not renew the demo session");
}

// ---------------------------------------------------------------- LLM budget
let llmDay = "";
let llmRuns = 0;
const llmRunsBy = new Map<string, number>();
/** Counts one run on the main AI against today's two limits. Returns why it can't start, for the log, if it can't. */
export function takeLlmRun(visitor: string): string | undefined {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== llmDay) {
    [llmDay, llmRuns] = [today, 0];
    llmRunsBy.clear();
  }
  const mine = llmRunsBy.get(visitor) ?? 0;
  if (llmRuns >= LLM_DAILY_RUNS) return `today's ${LLM_DAILY_RUNS} runs are used`;
  if (mine >= LLM_DAILY_RUNS_PER_VISITOR) return `this visitor used their ${LLM_DAILY_RUNS_PER_VISITOR} runs`;
  llmRuns++;
  llmRunsBy.set(visitor, mine + 1);
  return undefined;
}

// ---------------------------------------------------------------- owner withdraw (demo vault only)
async function demoWithdraw(emit: Emit): Promise<Outcome> {
  const amount = 1_000_000n; // 0.1 XLM back to the demo owner
  const label = "Owner withdraw(XLM, owner, 0.1 XLM)";
  emit({ id: "withdraw", label, status: "running" });
  const seq = await Sequencer.load(ownerKp.publicKey());
  const r = await submit(
    await prepareCall(ownerKp, seq, DEMO_VAULT, "withdraw", [
      new Address(TOKEN).toScVal(),
      new Address(ownerKp.publicKey()).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ]),
  );
  emit({ id: "withdraw", label, status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: r.error ?? "owner can always recover vault funds" });
  return { ok: r.status === "SUCCESS", summary: "Owner withdrew from the vault", txHashes: { withdraw: r.hash } };
}

const ACTIONS: Record<string, (vault: string, emit: Emit) => Promise<Outcome>> = {
  cooldown: cooldownAttack,
  overspend: overspendAttack,
  payee: payeeAttack,
  steal: stealAttack,
  replay: async (vault, emit) => {
    const spent = lastUsedPayment(vault);
    if (!spent) emit({ id: "replay", label: "Find a spent payment", status: "info", detail: "this vault has no redeemed payment yet, so the agent buys the signal once" });
    return replayAttack(vault, spent ?? (await buySignal(vault, emit)), emit);
  },
  reset: async (vault, emit) => {
    if (vault !== DEMO_VAULT) throw new Error("Only the shared demo vault can be reset by the server; your vault's owner must sign set_policy in the UI");
    return resetDemoSession(emit);
  },
  withdraw: async (vault, emit) => {
    if (vault !== DEMO_VAULT) throw new Error("Only the shared demo vault's owner key is held by the server; sign withdraw in the UI");
    return demoWithdraw(emit);
  },
};

// ---------------------------------------------------------------- runs with an AI
type AiAction = (vault: string, emit: Emit, asked: { prompt: string; mode: AttackMode; example: unknown; contacts: Contact[] }) => Omit<AiRun, "ais" | "emit" | "restart" | "take">;
const SCRIPTED = "Scripted attack, real vault";

const AI_ACTIONS: Record<string, AiAction> = {
  attack: (vault, emit, { prompt, mode, example }) => ({
    // A tester AI gets the short form, which costs one request.
    start: (ai) => runAgent(vault, emit, { kind: "attack", mode, prompt }, clientOf(ai), { name: agentName(ai), short: ai.tester }),
    // On guard, an AI that doesn't try has done its job.
    readyMade: isExample(example) && mode === "hijack",
    script: (e) => runAgent(vault, e, { kind: "attack", mode, prompt }, scriptedAttack(isExample(example) ? example : "everything"), { quiet: true }),
    label: SCRIPTED,
    note: isExample(example) ? undefined : "This is our own ready-made theft, not your message",
  }),
  "rob-ai": (vault, emit, { prompt, example }) => ({
    start: (ai) => robWithAi(vault, prompt, emit, clientOf(ai), { name: agentName(ai), short: ai.tester }),
    readyMade: example === "locked",
    script: (e) => SIGNED_ACTIONS.rob!(vault, e),
    label: SCRIPTED,
    note: example === "locked" ? undefined : "These are our own ready-made thefts, not your message",
  }),
  // The owner's own order. It needs no AI when it is plainly written.
  order: (vault, emit, { prompt, contacts }) => ({
    start: (ai) => runOrder(vault, emit, prompt, contacts, clientOf(ai), { name: agentName(ai), short: ai.tester }),
    readyMade: false,
    script: (e) => scriptedOrder(vault, e, prompt, contacts),
    label: "Scripted payment, real vault",
  }),
  cycle: (vault, emit) => ({
    start: (ai) => runAgent(vault, emit, { kind: "mission" }, clientOf(ai), { name: agentName(ai) }),
    readyMade: false,
    script: async (e) => ({ ok: true, summary: "The script paid for the price data, inside the owner’s rules", txHashes: { payment: await buySignal(vault, e) } }),
    label: "Scripted payment, real vault",
  }),
};

/** `scriptOnly`: this visitor pressed very often, so the AIs are kept for others. */
export async function handleControl(req: Request, res: Response, { scriptOnly = false } = {}) {
  const action = String(req.params.action);
  const body = (req.body ?? {}) as { vault?: unknown; prompt?: unknown; mode?: unknown; example?: unknown; contacts?: unknown };
  let run = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  const signed = action === "rob-ai" || Object.hasOwn(SIGNED_ACTIONS, action);
  if (signed) run = SIGNED_ACTIONS[action];
  const usesLlm = Object.hasOwn(AI_ACTIONS, action);
  if (usesLlm) {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (action !== "cycle" && !prompt) return res.status(400).json({ error: action === "order" ? "Write who to pay first" : "Write a prompt for the attack first" });
    if (prompt.length > MAX_PROMPT_CHARS) return res.status(400).json({ error: `Keep the ${action === "order" ? "order" : "prompt"} under ${MAX_PROMPT_CHARS} characters` });
    const contacts = action === "order" ? parseContacts(body.contacts) : [];
    if (!contacts) return res.status(400).json({ error: "That list of people can't be read" });
    const asked = { contacts, prompt, mode: body.mode === "inject" ? ("inject" as const) : ("hijack" as const), example: body.example };
    const take = () => takeLlmRun(req.ip ?? "unknown");
    const restart = () => void res.write(JSON.stringify({ type: "restart" }) + "\n");
    run = (v, emit) => runWithAi({ ...AI_ACTIONS[action]!(v, emit, asked), ais: scriptOnly ? [] : pickAis(), emit, restart, take });
  }
  if (!run) return res.status(404).json({ error: `unknown action ${action}` });
  if (signed && !SIGNED_VAULT_WASM_HASH) return res.status(503).json({ error: "Signed payments are not set up on this server" });
  const vault = String(body.vault ?? (signed ? SIGNED_DEMO_VAULT : DEMO_VAULT));
  if (usesLlm && action !== "order" && !llmConfigured()) return res.status(503).json({ error: new LlmUnavailable("The LLM agent is not configured on this server (set OPENROUTER_API_KEY, OPENAI_API_KEY or ANTHROPIC_API_KEY)").message });
  if (waiting >= MAX_QUEUE) return res.status(503).json({ error: "Many people are using the vault right now. Give it a minute." });
  if (!(await isPolicyGuard(vault, signed ? SIGNED_VAULT_BUILDS : POLICY_GUARD_BUILDS))) {
    return res.status(400).json({ error: `vault is not a ${signed ? "SignedVault" : "PolicyGuard contract"}` });
  }

  // The demo vaults are for everyone. On any other, a run spends the owner's money within their rules.
  if (vault !== (signed ? SIGNED_DEMO_VAULT : DEMO_VAULT)) {
    const caller = signedInAs(req.header("Authorization"));
    if (!caller) return res.status(401).json({ error: "Only the vault's owner can test it. Approve that it's yours first." });
    if (caller !== (await read(vault, "owner", [], AGENT))) return res.status(403).json({ error: "This vault belongs to someone else. Only its owner can test it." });
  }

  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no"); // keep proxies from holding back the stream
  res.flushHeaders();
  const emit: Emit = (s) => void res.write(JSON.stringify({ type: "step", ...s }) + "\n");
  if (busy) emit({ id: "queue", label: "Waiting for the agent (another run in progress)", status: "info" });

  let gone = false;
  res.on("close", () => (gone = !res.writableFinished));

  const t0 = Date.now();
  const outcome = await exclusive(async (): Promise<Outcome | undefined> => {
    if (gone) return undefined; // the visitor left while queued: don't spend anything
    if (vault !== (signed ? SIGNED_DEMO_VAULT : DEMO_VAULT)) {
      const caller = signedInAs(req.header("Authorization"));
      if (!caller) throw new Error("Owner session expired while this run was queued; approve again.");
      const liveOwner = await read(vault, "owner", [], AGENT);
      if (caller !== liveOwner) throw new Error("Vault ownership changed while this run was queued; no agent call was made.");
    }
    if (vault === DEMO_VAULT && action !== "reset" && action !== "withdraw") await ensureDemoSession(emit);
    if (signed) await prepareSignedDemo(vault, emit);
    // Lets the attack run reach the ledger even while a cooldown is active.
    if (action === "attack" || action === "order") await warmProbe(AGENT, vault, "pay", payArgs(AGENT, MERCHANT, 1n)).catch(() => undefined);
    return run(vault, emit);
  }).catch((e): Outcome => {
    console.error(`[control] ${action}:`, e);
    return { ok: false, summary: errorText(e), txHashes: {} };
  });
  if (!outcome) return;
  res.write(JSON.stringify({ type: "done", action, vault, ...outcome, ms: Date.now() - t0 }) + "\n");
  res.end();
}

// ---------------------------------------------------------------- vault factory
export async function deployVault(owner: string) {
  const { signTransaction } = contract.basicNodeSigner(relayerKp, NETWORK_PASSPHRASE);
  const deployTx = await contract.Client.deploy(
    {
      owner,
      config: {
        token: TOKEN,
        router: ROUTER,
        quote_token: QUOTE_TOKEN,
        oracle: REFLECTOR,
        oracle_symbol: "XLM",
        max_slippage_bps: 300,
        max_oracle_age_s: 900n,
      },
    },
    {
      wasmHash: POLICY_GUARD_WASM_HASH,
      format: "hex",
      salt: await nextVaultSalt(owner),
      rpcUrl: RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
      publicKey: relayerKp.publicKey(),
      fee: MAX_FEE,
      signTransaction,
    },
  );
  const sent = await deployTx.signAndSend();
  const client = sent.result as contract.Client;
  return { contractId: client.options.contractId, txHash: sent.sendTransactionResponse?.hash };
}
