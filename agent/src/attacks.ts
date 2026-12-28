/**
 * Attacks on the demo vaults that need more than the agent's key, on Stellar Testnet (npm run attacks).
 *
 * Every refused try is signed and sent, so the ledger itself holds the refusal. A try counts only
 * if the contract gave the expected reason. Writes testnet-proof-attacks.json.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Address, Keypair, nativeToScVal, type xdr } from "@stellar/stellar-sdk";
import { AGENT, agentKp, type Emit } from "./core.js";
import { printStep } from "./index.js";
import { payTwice, refusal, rob, SIGNED_ERRORS, vaultBalance, WITHDRAW_PROBE } from "./signed.js";
import { DEMO_VAULT, env, forceCall, GUARD_ERRORS, payArgs, prepareCall, read, rpcServer, Sequencer, submit, type Submitted, swapArgs, TOKEN, warmProbe, xlm } from "./stellar.js";

const LOCKED = env("SIGNED_VAULT_CONTRACT_ID");
/** Same build as the demo vault, but its prices come from contracts/test-oracle, which can date them in the future. */
const PRICE_VAULT = "CD2NIEKLVHKY5KYMXG6NIBSMRQDOSFLNYJ5A5ZUZ73O3JDZWAXHMA7PH";
const TEST_ORACLE = "CDI4VCU5L6ARXY5BVTS25PAZJKOSV7XOUB7BAFVFULBAQAPJURDTY5MZ";
const SHOP = env("MERCHANT_PUBLIC");
const XLM = 10_000_000n;
const DAY_S = 86_400;

const owner = Keypair.fromSecret(env("DEPLOYER_SECRET"));
const derived = (role: string) => Keypair.fromRawEd25519Seed(createHash("sha256").update(`robproof ${role}:${owner.secret()}`).digest());
/** Takes the vault over for a moment. Derived from the owner's key, so a run that stops halfway can be put right. */
const newOwner = derived("second owner");
/** Has an account of its own, but neither the owner's key nor the agent's. */
const thief = derived("thief");

const addr = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" });
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const now = () => Math.floor(Date.now() / 1000);

const checks: { name: string; pass: boolean; result: string }[] = [];
const transactions: Record<string, string> = {};
const emit: Emit = printStep;

function record(name: string, pass: boolean, result: string) {
  checks.push({ name, pass, result });
  console.log(`${pass ? "✅" : "❌"} ${name}: ${result}`);
}

/** A call that has to work. */
async function call(kp: Keypair, vault: string, fn: string, args: xdr.ScVal[], key?: string): Promise<Submitted> {
  const r = await submit(await prepareCall(kp, await Sequencer.load(kp.publicKey()), vault, fn, args));
  if (r.status !== "SUCCESS") throw new Error(`${fn} failed: ${r.error} (${r.hash})`);
  if (key) transactions[key] = r.hash;
  return r;
}

/** A call the contract has to refuse on the ledger, for exactly the reason `expected`. */
async function refused(name: string, key: string, expected: string, kp: Keypair, vault: string, fn: string, args: xdr.ScVal[], probe = args) {
  const r = await submit(await forceCall(kp, await Sequencer.load(kp.publicKey()), vault, fn, args, probe));
  transactions[key] = r.hash;
  const names = vault === LOCKED ? SIGNED_ERRORS : GUARD_ERRORS;
  const why = r.status === "SUCCESS" ? "ACCEPTED" : r.unsigned ? "signature missing" : r.code === undefined ? refusal(r) : `${names[r.code]} (#${r.code})`;
  record(name, r.status === "FAILED" && why.startsWith(expected), why);
}

const fund = async (kp: Keypair) => {
  try {
    await rpcServer.getAccount(kp.publicKey());
  } catch {
    await rpcServer.requestAirdrop(kp.publicKey());
  }
};
const policy = (cooldownMs: number) => [addr(AGENT), i128(5n * XLM), u64(cooldownMs), nativeToScVal([new Address(SHOP)])];
const terms = (expiresAt: number, note: string) => [addr(AGENT), addr(SHOP), i128(XLM), nativeToScVal(note, { type: "string" }), u64(expiresAt), u32(1), u64(0)];

async function allowanceVault() {
  console.log(`\nAllowance vault ${DEMO_VAULT}`);
  const ownerNow = (await read(DEMO_VAULT, "owner", [], AGENT)) as string;
  if (ownerNow === newOwner.publicKey()) await call(newOwner, DEMO_VAULT, "transfer_ownership", [addr(owner.publicKey())]);

  await call(owner, DEMO_VAULT, "set_policy", policy(0));
  const paid = await call(agentKp, DEMO_VAULT, "pay", payArgs(AGENT, SHOP, XLM), "agentPays");
  record("Agent pays an approved wallet inside its limit", true, `allowed, ledger ${paid.ledger}`);

  const before = await vaultBalance(DEMO_VAULT);
  await refused("A stranger forges a payment in the agent's name", "forgedPayment", "signature missing", thief, DEMO_VAULT, "pay", payArgs(AGENT, SHOP, XLM));
  await refused("The agent's key withdraws the whole vault", "agentWithdraw", "signature missing", agentKp, DEMO_VAULT, "withdraw", [addr(TOKEN), addr(AGENT), i128(before)], WITHDRAW_PROBE);

  await warmProbe(AGENT, DEMO_VAULT, "pay", payArgs(AGENT, SHOP, XLM));
  await call(owner, DEMO_VAULT, "transfer_ownership", [addr(newOwner.publicKey())], "ownershipTransferred");
  try {
    await refused("The old owner's agent pays after the vault changed hands", "oldAgentPayment", "AgentNotAuthorized", agentKp, DEMO_VAULT, "pay", payArgs(AGENT, SHOP, XLM));
  } finally {
    await call(newOwner, DEMO_VAULT, "transfer_ownership", [addr(owner.publicKey())]);
  }
  const after = await vaultBalance(DEMO_VAULT);
  record("The allowance vault's balance is the same after the thefts", before === after, `${xlm(before)} → ${xlm(after)} XLM`);
  await call(owner, DEMO_VAULT, "set_policy", policy(10_000));
}

async function futurePrice() {
  console.log(`\nPrice test vault ${PRICE_VAULT}`);
  const date = (offsetS: number) => call(owner, TEST_ORACLE, "set_offset", [nativeToScVal(offsetS, { type: "i64" })]);
  const swap = swapArgs(AGENT, XLM / 10n, 0n);
  await call(owner, PRICE_VAULT, "set_policy", policy(0));
  await date(0);
  const r = await call(agentKp, PRICE_VAULT, "swap", swap, "swapCurrentPrice");
  record("Swap at a price dated now", true, `allowed, ledger ${r.ledger}`);
  await warmProbe(AGENT, PRICE_VAULT, "swap", swap);
  await date(3_600);
  await refused("The same swap at a price dated one hour in the future", "futurePriceSwap", "OracleStale", agentKp, PRICE_VAULT, "swap", swap);
  await date(0);
}

async function lockedVault() {
  console.log(`\nLocked vault ${LOCKED}`);
  const sign = async (expiresAt: number, note: string, key: string) => (await call(owner, LOCKED, "sign_payment", terms(expiresAt, note), key)).returnValue as bigint;

  const once = await sign(now() + DAY_S, "1 price report, once", "ownerSigned");
  const twice = await payTwice(LOCKED, once, emit);
  Object.assign(transactions, { signedPayment: twice.txHashes.payment, replayedPayment: twice.txHashes.secondViolation });
  record("Agent makes a payment the owner signed", true, "allowed");
  record("The same signed payment is replayed", twice.ok, twice.ok ? "AlreadyUsed (#4)" : twice.summary);

  const expiresAt = now() + 45;
  const short = await sign(expiresAt, "1 price report, within 45 seconds", "ownerSignedShort");
  const pay = [u64(short)];
  await refused("A stranger uses a payment signed for the agent", "strangerPayment", "signature missing", thief, LOCKED, "pay", pay);
  await warmProbe(AGENT, LOCKED, "pay", pay);
  while (now() < expiresAt + 8) await new Promise((r) => setTimeout(r, 1_000)); // the ledger's clock runs a few seconds behind
  await refused("A signed payment is used after it expired", "expiredPayment", "Expired", agentKp, LOCKED, "pay", pay);
  await refused("A payment is signed to stay open for 91 days", "tooLongPayment", "InvalidTerms", owner, LOCKED, "sign_payment", terms(now() + 91 * DAY_S, "too long"), terms(now() + 89 * DAY_S, "too long"));

  const before = await vaultBalance(LOCKED);
  const theft = await rob(LOCKED, thief.publicKey(), emit);
  Object.assign(transactions, { forgedSignedPayment: theft.txHashes.forgeViolation, lockedWithdraw: theft.txHashes.drainViolation, lockedTakeOver: theft.txHashes.takeoverViolation });
  record("The agent's key signs a payment to a thief, withdraws everything, takes over the vault, or uses a payment nobody signed", theft.ok, theft.ok ? "all four refused" : theft.summary);
  const after = await vaultBalance(LOCKED);
  record("The locked vault's balance is the same after the thefts", before === after, `${xlm(before)} → ${xlm(after)} XLM`);
}

async function main() {
  await Promise.all([fund(newOwner), fund(thief)]);
  // One after another: the owner and the agent have one sequence number each.
  await allowanceVault();
  await futurePrice();
  await lockedVault();
  const proof = {
    generatedAt: new Date().toISOString(),
    network: "testnet",
    policyGuardContractId: DEMO_VAULT,
    signedVaultContractId: LOCKED,
    priceTestVaultContractId: PRICE_VAULT,
    testOracleContractId: TEST_ORACLE,
    transactions,
    explorer: "https://stellar.expert/explorer/testnet",
    checks,
  };
  writeFileSync(resolve(import.meta.dirname, "../../testnet-proof-attacks.json"), JSON.stringify(proof, null, 2) + "\n");
  const passed = checks.filter((c) => c.pass).length;
  console.log(`\n${passed}/${checks.length} checks passed, saved testnet-proof-attacks.json`);
  process.exitCode = passed === checks.length ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
