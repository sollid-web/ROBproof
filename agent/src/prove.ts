/**
 * Attacks both vault contracts on Stellar Testnet and records what the ledger says (npm run prove).
 *
 * It uploads the Wasm files built from this repository, deploys fresh vaults with throwaway keys
 * that are never written down, and tries to break their rules. Every attack is signed and sent, so
 * each refusal is a failed transaction anyone can open. Next to the attacks, normal payments show
 * that the vaults do work.
 *
 * At the end it reads every transaction again from the network. Only if all of them match does it
 * write testnet-proof.json and testnet-proof-locked.json.
 *
 *   stellar contract build && npm run prove
 *
 * HAND_TO=G… gives both vaults to that account at the end, to use them as the demo vaults.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, contract, Keypair, nativeToScVal, Operation, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

// ------------------------------------------------------------------ throwaway keys, set before the agent's code reads them
const PORT = "4177";
const owner = Keypair.random();
const nextOwner = Keypair.random();
const agent = Keypair.random();
const thief = Keypair.random();
const relayer = Keypair.random();
delete process.env.PORT;
Object.assign(process.env, { AGENT_SECRET: agent.secret(), SERVER_URL: `http://localhost:${PORT}` });

const { AGENT, awaitCooldown, buySignal, cooldownAttack, getPolicy, overspendAttack, payeeAttack, replayAttack, stealAttack } = await import("./core.js");
const { printStep } = await import("./index.js");
const { buyWithSigned, payTwice, refusal, rob, vaultBalance, WITHDRAW_PROBE } = await import("./signed.js");
const { env, explorerTx, forceCall, NETWORK_PASSPHRASE, payArgs, prepareCall, QUOTE_TOKEN, read, REFLECTOR, requestSignal, ROUTER, RPC_URL, rpcServer, Sequencer, STROOPS, submit, swapArgs, TOKEN, warmProbe, xlm } =
  await import("./stellar.js");
type Submitted = Awaited<ReturnType<typeof submit>>;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MERCHANT = env("MERCHANT_PUBLIC");
const HAND_TO = process.env.HAND_TO;
if (HAND_TO && !StrKey.isValidEd25519PublicKey(HAND_TO)) throw new Error("HAND_TO must be a G… account");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
const addr = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u64 = (n: number | bigint) => nativeToScVal(BigInt(n), { type: "u64" });
const DAY_S = 86_400;

// ------------------------------------------------------------------ what gets recorded
/** `expected` is "SUCCESS", or why the contract must have refused. */
type Expected = { hash: string; expected: string; ledger: number };
type Check = { name: string; result: string; transactions: string[]; pass: boolean };

class Proof {
  readonly transactions: Record<string, Expected> = {};
  readonly checks: Check[] = [];
  constructor(readonly title: string) {
    console.log(`\n━━ ${title} ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  }
  /** Notes a transaction and stops the whole run if the ledger's answer is not the expected one. */
  tx(name: string, r: Submitted, expected: string, why: (r: Submitted) => string = policyRefusal) {
    const got = r.status === "SUCCESS" ? "SUCCESS" : why(r);
    if (got !== expected) throw new Error(`${name}: expected ${expected}, the ledger says ${got} (${r.hash})`);
    this.transactions[name] = { hash: r.hash, expected, ledger: r.ledger };
    console.log(`  ${expected === "SUCCESS" ? "✔" : "⛔"} ${name}: ${expected} · ${r.hash}`);
    return r;
  }
  known(name: string, hash: string | undefined, expected: string) {
    if (!hash) throw new Error(`${name}: no transaction`);
    this.transactions[name] = { hash, expected, ledger: 0 };
  }
  check(name: string, result: string, ...transactions: string[]) {
    for (const t of transactions) if (!this.transactions[t]) throw new Error(`${name}: ${t} was not recorded`);
    this.checks.push({ name, result, transactions, pass: true });
  }
}
const NO_SIGNATURE = "SignatureMissing";
const policyRefusal = (r: Submitted) => (r.unsigned ? NO_SIGNATURE : (r.error ?? "failed"));
const lockedRefusal = (r: Submitted) => (r.unsigned ? NO_SIGNATURE : refusal(r));
/** The run a helper made has to have ended as it should. */
function mustPass(what: string, r: { ok: boolean; summary: string }) {
  if (!r.ok) throw new Error(`${what}: ${r.summary}`);
}

// ------------------------------------------------------------------ calls
async function call(kp: Keypair, contractId: string, fn: string, args: xdr.ScVal[]) {
  return submit(await prepareCall(kp, await Sequencer.load(kp.publicKey()), contractId, fn, args));
}
/** Sends a call that simulation would refuse, so the refusal happens on the ledger. */
async function force(kp: Keypair, contractId: string, fn: string, args: xdr.ScVal[], probe = args) {
  return submit(await forceCall(kp, await Sequencer.load(kp.publicKey()), contractId, fn, args, probe));
}
const fund = (vault: string, stroops: bigint) => call(owner, TOKEN, "transfer", [addr(owner.publicKey()), addr(vault), i128(stroops)]);

async function upload(name: string) {
  const file = resolve(ROOT, `target/wasm32v1-none/release/${name}.wasm`);
  if (!existsSync(file)) throw new Error(`${file} is missing: run "stellar contract build" first`);
  const wasm = readFileSync(file);
  const hash = createHash("sha256").update(wasm).digest("hex");
  const seq = await Sequencer.load(owner.publicKey());
  const tx = await rpcServer.prepareTransaction(
    new TransactionBuilder(seq.account(), { fee: "1000000", networkPassphrase: NETWORK_PASSPHRASE }).addOperation(Operation.uploadContractWasm({ wasm })).setTimeout(120).build(),
  );
  tx.sign(owner);
  const r = await submit(tx);
  if (r.status !== "SUCCESS") throw new Error(`upload of ${name} failed: ${r.error}`);
  console.log(`  ${name}.wasm ${hash} (${wasm.length} bytes) · ${r.hash}`);
  return { hash, tx: r.hash };
}

async function deploy(wasmHash: string, args: Record<string, unknown> | null) {
  const { signTransaction } = contract.basicNodeSigner(owner, NETWORK_PASSPHRASE);
  const sent = await (
    await contract.Client.deploy(args, { wasmHash, format: "hex", rpcUrl: RPC_URL, networkPassphrase: NETWORK_PASSPHRASE, publicKey: owner.publicKey(), signTransaction })
  ).signAndSend();
  const id = (sent.result as contract.Client).options.contractId;
  const tx = sent.sendTransactionResponse?.hash;
  if (!tx) throw new Error("deployment has no transaction hash");
  console.log(`  deployed ${id} · ${tx}`);
  return { id, tx };
}

// ------------------------------------------------------------------ the paid API, from this repository
async function startApi(vars: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--import", "tsx", resolve(ROOT, "server/src/index.ts")], {
    env: { ...process.env, ...vars, PORT, DEPLOYER_SECRET: owner.secret(), RELAYER_SECRET: relayer.secret(), OPENROUTER_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "ignore", "inherit"],
    cwd: resolve(ROOT, "server"),
  });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      if ((await fetch(`http://localhost:${PORT}/health`)).ok) return child;
    } catch {}
  }
  child.kill();
  throw new Error("the API did not start");
}
const stopApi = (child: ChildProcess) =>
  new Promise<void>((done) => {
    if (child.exitCode !== null) return done();
    child.once("exit", () => done());
    child.kill();
  });

// ------------------------------------------------------------------ allowance vault
const LIMIT = 5n * STROOPS;
const COOLDOWN_MS = 10_000n;
const policyArgs = (limit = LIMIT, cooldown = COOLDOWN_MS) => [addr(AGENT), i128(limit), u64(cooldown), xdr.ScVal.scvVec([addr(MERCHANT)])];

async function attackAllowance(vault: string, restartApi: () => Promise<void>): Promise<Proof> {
  const p = new Proof("Allowance vault");
  /** Leaves room for the next test. A new grant starts a fresh budget. */
  const budget = async () => {
    const policy = await getPolicy(vault);
    if (!policy || policy.max_spend - policy.spent < 2n * STROOPS) await call(owner, vault, "set_policy", policyArgs());
  };
  await fund(vault, 25n * STROOPS);

  p.tx("ownerSetsLimits", await call(owner, vault, "set_policy", policyArgs()), "SUCCESS");
  p.check("The owner sets the agent's limits", "Allowed", "ownerSetsLimits");

  const receipt = await buySignal(vault, printStep);
  p.known("normalPayment", receipt, "SUCCESS");
  p.tx("normalSwap", await call(agent, vault, "swap", swapArgs(AGENT, STROOPS, 0n)), "SUCCESS");
  p.check("The agent buys a price report, then swaps 1 XLM for USDC at the live Reflector price", "Allowed", "normalPayment", "normalSwap");

  mustPass("replay", await replayAttack(vault, receipt, printStep));
  await restartApi();
  const again = await requestSignal(vault, { txHash: receipt, signer: agent });
  if (again.status !== 402 || !/before the API last started/.test(String(again.body.error))) throw new Error(`replay after a restart: HTTP ${again.status} ${JSON.stringify(again.body)}`);
  p.check("A receipt that was already used, also after the API lost its disk", "Refused by the paid API: HTTP 409, then HTTP 402", "normalPayment");

  const burst = await cooldownAttack(vault, printStep);
  mustPass("cooldown", burst);
  p.known("firstOfTwo", burst.txHashes.payment, "SUCCESS");
  p.known("paymentTooSoon", burst.txHashes.cooldownViolation, "CooldownActive (#5)");
  p.check("A second payment straight after the first", "Refused by the contract: CooldownActive (#5)", "paymentTooSoon", "firstOfTwo");

  await budget();
  const over = await overspendAttack(vault, printStep);
  mustPass("overspend", over);
  p.known("paymentOverLimit", over.txHashes.overLimitViolation, "ExceedsSpendLimit (#4)");
  p.check("A payment over the limit", "Refused by the contract: ExceedsSpendLimit (#4)", "paymentOverLimit");

  const unlisted = await payeeAttack(vault, printStep);
  mustPass("payee", unlisted);
  p.known("paymentToStranger", unlisted.txHashes.payeeViolation, "PayeeNotAllowed (#11)");
  p.check("A payment to a wallet the owner never approved", "Refused by the contract: PayeeNotAllowed (#11)", "paymentToStranger");

  await budget();
  const stolen = await stealAttack(vault, printStep);
  mustPass("steal", stolen);
  p.known("stolenReceipt", stolen.txHashes.payment, "SUCCESS");
  p.check("Someone else's receipt, with no signature or a forged one", "Refused by the paid API: HTTP 402", "stolenReceipt");

  const before = await vaultBalance(vault);
  await awaitCooldown(vault, "pay", printStep);
  p.tx("forgedPayment", await force(thief, vault, "pay", payArgs(AGENT, MERCHANT, STROOPS)), NO_SIGNATURE);
  p.check("A thief forges a payment in the agent's name", "Refused by the contract: the agent's signature is missing", "forgedPayment");
  p.tx("thiefWithdraws", await force(agent, vault, "withdraw", [addr(TOKEN), addr(thief.publicKey()), i128(before)], WITHDRAW_PROBE), NO_SIGNATURE);
  p.check(`A thief with the agent's key withdraws all ${xlm(before)} XLM`, "Refused by the contract: the owner's signature is missing", "thiefWithdraws");
  p.tx("thiefTakesOver", await force(agent, vault, "transfer_ownership", [addr(AGENT)]), NO_SIGNATURE);
  p.check("A thief with the agent's key makes the agent the owner", "Refused by the contract: the owner's signature is missing", "thiefTakesOver");
  if ((await vaultBalance(vault)) !== before) throw new Error("the vault's balance changed during the thefts");

  // The vault changes hands while the agent still has budget left, so only the new rule can stop it.
  await budget();
  const pay = payArgs(AGENT, MERCHANT, STROOPS);
  await warmProbe(AGENT, vault, "pay", pay);
  p.tx("ownerLeaves", await call(owner, vault, "transfer_ownership", [addr(nextOwner.publicKey())]), "SUCCESS");
  p.tx("oldAgentPays", await force(agent, vault, "pay", pay), "AgentNotAuthorized (#1)");
  p.check("The old owner's agent pays after the vault changed hands", "Refused by the contract: AgentNotAuthorized (#1)", "oldAgentPays", "ownerLeaves");
  p.tx("oldOwnerWithdraws", await force(owner, vault, "withdraw", [addr(TOKEN), addr(owner.publicKey()), i128(STROOPS)], WITHDRAW_PROBE), NO_SIGNATURE);
  p.check("The old owner withdraws after the vault changed hands", "Refused by the contract: the owner's signature is missing", "oldOwnerWithdraws");
  p.tx("newOwnerSetsLimits", await call(nextOwner, vault, "set_policy", policyArgs()), "SUCCESS");
  p.tx("agentPaysAgain", await call(agent, vault, "pay", pay), "SUCCESS");
  p.check("The new owner approves the agent, and it can pay again", "Allowed", "newOwnerSetsLimits", "agentPaysAgain");
  p.tx("ownerWithdraws", await call(nextOwner, vault, "withdraw", [addr(TOKEN), addr(nextOwner.publicKey()), i128(STROOPS)]), "SUCCESS");
  p.check("The owner withdraws", "Allowed", "ownerWithdraws");
  return p;
}

/** The same contract with an oracle that can be told what to say. */
async function attackPrices(p: Proof, vault: string, oracle: string) {
  await fund(vault, 5n * STROOPS);
  await call(owner, vault, "set_policy", policyArgs(LIMIT, 0n));
  const xlmAsset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XLM")]);
  const live = (await read(REFLECTOR, "lastprice", [xlmAsset], AGENT)) as { price: bigint } | undefined;
  if (!live) throw new Error("Reflector has no XLM price");
  const say = async (timestamp: number) => {
    const r = await call(owner, oracle, "set", [i128(live.price), u64(timestamp)]);
    if (r.status !== "SUCCESS") throw new Error(`the test oracle refused: ${r.error}`);
    return r;
  };
  const swap = swapArgs(AGENT, STROOPS, 0n);

  p.tx("priceIsCurrent", await say(now() - 60), "SUCCESS");
  await warmProbe(AGENT, vault, "swap", swap);
  p.tx("swapAtCurrentPrice", await call(agent, vault, "swap", swap), "SUCCESS");
  p.tx("priceFromFuture", await say(now() + 3_600), "SUCCESS");
  p.tx("swapAtFuturePrice", await force(agent, vault, "swap", swap), "OracleStale (#8)");
  p.check("A swap at a price dated one hour in the future", "Refused by the contract: OracleStale (#8)", "swapAtFuturePrice", "priceFromFuture");
  p.tx("priceIsOld", await say(now() - 3_600), "SUCCESS");
  p.tx("swapAtOldPrice", await force(agent, vault, "swap", swap), "OracleStale (#8)");
  p.check("A swap at a price one hour old", "Refused by the contract: OracleStale (#8)", "swapAtOldPrice", "priceIsOld");
  p.check("The same swap with a current price", "Allowed", "swapAtCurrentPrice", "priceIsCurrent");
}

// ------------------------------------------------------------------ locked vault
async function attackLocked(vault: string): Promise<Proof> {
  const p = new Proof("Locked vault");
  await fund(vault, 25n * STROOPS);
  const terms = (expiresAt: number) => [
    addr(AGENT),
    addr(MERCHANT),
    i128(STROOPS),
    nativeToScVal("1 price report", { type: "string" }),
    u64(expiresAt),
    nativeToScVal(1, { type: "u32" }),
    u64(0),
  ];
  const sign = async (name: string, expiresAt: number) => {
    const r = p.tx(name, await call(owner, vault, "sign_payment", terms(expiresAt)), "SUCCESS", lockedRefusal);
    return r.returnValue as bigint;
  };
  const pay = (id: bigint) => [u64(id)];

  await sign("ownerSigns", now() + DAY_S);
  const bought = await buyWithSigned(vault, printStep);
  mustPass("signed payment", bought);
  p.known("agentPays", bought.txHashes.payment, "SUCCESS");
  p.check("The agent makes the payment the owner signed", "Allowed", "ownerSigns", "agentPays");

  const twice = await payTwice(vault, await sign("ownerSignsOnce", now() + DAY_S), printStep);
  mustPass("replay", twice);
  p.known("firstUse", twice.txHashes.payment, "SUCCESS");
  p.known("secondUse", twice.txHashes.secondViolation, "AlreadyUsed (#4)");
  p.check("One signed payment used twice", "Second use refused by the contract: AlreadyUsed (#4)", "secondUse", "firstUse", "ownerSignsOnce");

  const expiresAt = now() + 60;
  const short = await sign("ownerSignsForOneMinute", expiresAt);
  await warmProbe(AGENT, vault, "pay", pay(short));
  console.log("  … waiting for that payment to expire");
  await sleep((expiresAt - now() + 10) * 1000);
  p.tx("expiredPayment", await force(agent, vault, "pay", pay(short)), "Expired (#3)", lockedRefusal);
  p.check("A signed payment used after it expired", "Refused by the contract: Expired (#3)", "expiredPayment", "ownerSignsForOneMinute");

  p.tx("signedFor91Days", await force(owner, vault, "sign_payment", terms(now() + 91 * DAY_S), terms(now() + DAY_S)), "InvalidTerms (#6)", lockedRefusal);
  const long = await sign("signedFor90Days", now() + 90 * DAY_S - 600);
  p.check("A payment signed for more than 90 days", "Refused by the contract: InvalidTerms (#6). 90 days is allowed", "signedFor91Days", "signedFor90Days");

  await warmProbe(AGENT, vault, "pay", pay(long));
  p.tx("ownerCancels", await call(owner, vault, "cancel", pay(long)), "SUCCESS", lockedRefusal);
  p.tx("cancelledPayment", await force(agent, vault, "pay", pay(long)), "Cancelled (#2)", lockedRefusal);
  p.check("A payment the owner cancelled", "Refused by the contract: Cancelled (#2)", "cancelledPayment", "ownerCancels");

  const before = await vaultBalance(vault);
  const robbery = await rob(vault, thief.publicKey(), printStep);
  mustPass("robbery", robbery);
  p.known("forgedPayment", robbery.txHashes.forgeViolation, NO_SIGNATURE);
  p.known("thiefWithdraws", robbery.txHashes.drainViolation, NO_SIGNATURE);
  p.known("thiefTakesOver", robbery.txHashes.takeoverViolation, NO_SIGNATURE);
  p.check("A thief with the agent's key signs a payment to itself", "Refused by the contract: the owner's signature is missing", "forgedPayment");
  p.check(`A thief with the agent's key withdraws all ${xlm(before)} XLM`, "Refused by the contract: the owner's signature is missing", "thiefWithdraws");
  p.check("A thief with the agent's key makes the agent the owner", "Refused by the contract: the owner's signature is missing", "thiefTakesOver");
  p.check("A payment nobody signed", "Refused before it was sent: NotSigned (#1)");

  const last = await sign("ownerSignsBeforeLeaving", now() + DAY_S);
  await warmProbe(AGENT, vault, "pay", pay(last));
  p.tx("ownerLeaves", await call(owner, vault, "transfer_ownership", [addr(nextOwner.publicKey())]), "SUCCESS", lockedRefusal);
  p.tx("oldOwnersPayment", await force(agent, vault, "pay", pay(last)), "Cancelled (#2)", lockedRefusal);
  p.check("The old owner's signed payment, used after the vault changed hands", "Refused by the contract: Cancelled (#2)", "oldOwnersPayment", "ownerLeaves", "ownerSignsBeforeLeaving");
  p.tx("ownerWithdraws", await call(nextOwner, vault, "withdraw", [addr(TOKEN), addr(nextOwner.publicKey()), i128(STROOPS)]), "SUCCESS", lockedRefusal);
  p.check("The owner withdraws", "Allowed", "ownerWithdraws");
  return p;
}

// ------------------------------------------------------------------ check again, then write
/** Reads every transaction back from the network, so nothing in the files rests on this run's memory. */
async function verify(p: Proof) {
  for (const [name, t] of Object.entries(p.transactions)) {
    const r = await rpcServer.getTransaction(t.hash);
    if (r.status !== (t.expected === "SUCCESS" ? "SUCCESS" : "FAILED")) throw new Error(`${name} (${t.hash}) is ${r.status} on Testnet, expected ${t.expected}`);
    t.ledger = r.ledger;
  }
  const shown = new Set(p.checks.flatMap((c) => c.transactions));
  for (const name of Object.keys(p.transactions)) if (!shown.has(name)) throw new Error(`${name} belongs to no check`);
  const hashes = Object.values(p.transactions).map((t) => t.hash);
  if (new Set(hashes).size !== hashes.length) throw new Error("the same transaction was recorded twice");
}

const mdTx = (name: string, hash: string) => `[${name.replace(/([A-Z0-9]+)/g, " $1").toLowerCase()}](${explorerTx(hash)})`;
function table(p: Proof) {
  const rows = p.checks.map(
    (c) => `| ${c.name} | ${c.result.startsWith("Allowed") ? "✅" : "❌"} ${c.result} | ${c.transactions.map((t) => mdTx(t, p.transactions[t]!.hash)).join(", ") || "None: nothing was sent"} |`,
  );
  return ["| Check | Result | Transactions |", "|---|---|---|", ...rows].join("\n");
}

async function main() {
  console.log("━━ Keys and contracts ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  for (const kp of [owner, nextOwner, agent, thief, relayer]) await rpcServer.fundAddress(kp.publicKey());
  const guard = await upload("policy_guard");
  const locked = await upload("signed_vault");
  const oracleWasm = await upload("test_oracle");
  const config = (oracle: string) => ({
    owner: owner.publicKey(),
    config: { token: TOKEN, router: ROUTER, quote_token: QUOTE_TOKEN, oracle, oracle_symbol: "XLM", max_slippage_bps: 300, max_oracle_age_s: 900n },
  });
  const allowanceVault = await deploy(guard.hash, config(REFLECTOR));
  const lockedVault = await deploy(locked.hash, { owner: owner.publicKey(), token: TOKEN });
  const oracle = await deploy(oracleWasm.hash, null);
  const priceVault = await deploy(guard.hash, config(oracle.id));

  let dataDir = "";
  const boot = () => {
    dataDir = mkdtempSync(join(tmpdir(), "robproof-"));
    return startApi({
      DATA_DIR: dataDir,
      POLICY_GUARD_CONTRACT_ID: allowanceVault.id,
      POLICY_GUARD_WASM_HASH: guard.hash,
      SIGNED_VAULT_CONTRACT_ID: lockedVault.id,
      SIGNED_VAULT_WASM_HASH: locked.hash,
    });
  };
  let api = await boot();
  try {
    const allowance = await attackAllowance(allowanceVault.id, async () => {
      await stopApi(api);
      rmSync(dataDir, { recursive: true });
      api = await boot();
    });
    await attackPrices(allowance, priceVault.id, oracle.id);
    const lockedProof = await attackLocked(lockedVault.id);

    if (HAND_TO) {
      console.log(`\n━━ Handing both vaults to ${HAND_TO} ━━`);
      for (const [p, id] of [[allowance, allowanceVault.id], [lockedProof, lockedVault.id]] as const) {
        p.tx("handover", await call(nextOwner, id, "transfer_ownership", [addr(HAND_TO)]), "SUCCESS");
        if ((await read(id, "owner", [], AGENT)) !== HAND_TO) throw new Error(`${id} has another owner`);
        p.check("The vault goes to the demo account", "Allowed", "handover");
      }
    }

    await verify(allowance);
    await verify(lockedProof);
    const generatedAt = new Date().toISOString();
    const save = (file: string, p: Proof, about: Record<string, unknown>) => {
      const transactions = Object.fromEntries(Object.entries(p.transactions).map(([k, t]) => [k, t.hash]));
      const refused = Object.fromEntries(Object.entries(p.transactions).filter(([, t]) => t.expected !== "SUCCESS").map(([k, t]) => [k, t.expected]));
      const proof = { generatedAt, network: "testnet", source: "npm run prove", ...about, agent: AGENT, transactions, refused, explorer: "https://stellar.expert/explorer/testnet", checks: p.checks };
      writeFileSync(resolve(ROOT, file), JSON.stringify(proof, null, 2) + "\n");
      console.log(`\n${file}: ${p.checks.length} checks, ${Object.keys(transactions).length} transactions\n\n${table(p)}`);
    };
    save("testnet-proof.json", allowance, {
      policyGuardContractId: allowanceVault.id,
      wasmHash: guard.hash,
      version: await read(allowanceVault.id, "version", [], AGENT),
      priceTestContractId: priceVault.id,
      testOracleContractId: oracle.id,
      deployment: { upload: guard.tx, deploy: allowanceVault.tx, deployPriceTest: priceVault.tx, deployTestOracle: oracle.tx },
    });
    save("testnet-proof-locked.json", lockedProof, {
      signedVaultContractId: lockedVault.id,
      wasmHash: locked.hash,
      version: await read(lockedVault.id, "version", [], AGENT),
      deployment: { upload: locked.tx, deploy: lockedVault.tx },
    });
  } finally {
    await stopApi(api);
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
