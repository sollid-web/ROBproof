/**
 * x402-style paywall: payment verification against vault and token events, and the
 * Reflector SEP-40 premium signal (price, momentum, 1h volatility, freshness).
 */
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Account, BASE_FEE, Contract, Keypair, rpc, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, paymentProofMessage, REFLECTOR, rpcServer, TOKEN } from "../../agent/src/stellar.js";
import { DATA_DIR, MERCHANT, PRICE, MAX_PAYMENT_AGE_S, ACCEPTED_WASM_HASHES } from "./config.js";

// ---------------------------------------------------------------- PolicyGuard identity
const wasmCache = new Map<string, string>();

/**
 * sha256 of the contract's Wasm, or null if it can't be fetched (not a Wasm
 * contract, or a transient RPC error). Only successful lookups are cached, so
 * an RPC hiccup doesn't make a valid vault look foreign until restart.
 */
export async function wasmHashOf(contractId: string): Promise<string | null> {
  const cached = wasmCache.get(contractId);
  if (cached) return cached;
  try {
    const wasm = await rpcServer.getContractWasmByContractId(contractId);
    const hash = createHash("sha256").update(wasm).digest("hex");
    wasmCache.set(contractId, hash);
    return hash;
  } catch {
    return null;
  }
}

export async function isPolicyGuard(contractId: string, hashes = ACCEPTED_WASM_HASHES): Promise<boolean> {
  if (!StrKey.isValidContract(contractId)) return false;
  const h = await wasmHashOf(contractId);
  return h !== null && hashes.includes(h);
}

// ---------------------------------------------------------------- replay store
const STORE = `${DATA_DIR}/used-payments.json`;

/** The receipts spent so far, or undefined if there is no complete list to read. */
export function readHistory(file: string): string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(parsed) && parsed.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h))) return parsed as string[];
    console.error(`[paywall] ${file} is not a list of transaction hashes`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`[paywall] can't read ${file}:`, e);
  }
  return undefined;
}
const history = readHistory(STORE);
const used = history ?? [];
const usedSet = new Set(used);
/**
 * Without a history (first start, or a host whose disk is new after every deploy), an older payment
 * may already have been spent. So only payments made since this start count, and no receipt works twice.
 */
const OLDEST_PAYMENT_S = history ? 0 : Math.floor(Date.now() / 1000);
const inFlight = new Set<string>();

export const isUsed = (h: string) => usedSet.has(h) || inFlight.has(h);
const lastFrom = new Map<string, string>();
/** The newest receipt this vault has spent since the server started. */
export const lastUsedPayment = (vault: string) => lastFrom.get(vault);
export function claim(h: string) {
  inFlight.add(h);
}
export function consume(h: string, vault: string) {
  if (usedSet.has(h)) throw new Error("Payment receipt was already consumed");
  const next = [...used, h];
  mkdirSync(dirname(STORE), { recursive: true });
  const temporary = `${STORE}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
  flush(temporary);
  renameSync(temporary, STORE);
  used.push(h);
  usedSet.add(h);
  lastFrom.set(vault, h);
  // Windows can't flush a folder, and doesn't let a program open one.
  if (process.platform !== "win32") flush(dirname(STORE), "r");
}
/** Waits until a file, or a folder's list of files, is really on the disk. Windows only flushes a file open for writing. */
function flush(path: string, flags = "r+") {
  const fd = openSync(path, flags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function release(h: string) {
  inFlight.delete(h);
}

// ---------------------------------------------------------------- verification
export class PaymentError extends Error {}

/** This server's clock and the ledger's are never exactly the same. A real payment must not fail over a few seconds. */
const CLOCK_SKEW_S = 30;

export function checkedPaymentAge(nowS: number, createdS: number, maxAgeS: number, oldestS = 0): number {
  const ageS = nowS - createdS;
  if (!Number.isFinite(ageS) || ageS < -CLOCK_SKEW_S) throw new PaymentError("Transaction timestamp is in the future or invalid");
  if (ageS > maxAgeS) throw new PaymentError(`Payment is too old (${ageS}s > ${maxAgeS}s)`);
  if (createdS < oldestS) throw new PaymentError("This payment was made before the API last started. Make a new one.");
  return Math.max(0, ageS);
}

export type VerifiedPayment = {
  txHash: string;
  ledger: number;
  vault: string;
  agent: string;
  to: string;
  amount: string;
  /** PolicyGuard only: a SignedVault has no session. */
  sessionSpent?: string;
  paidAtMs: string;
  ageSeconds: number;
};

/** True if `sigB64` is `agent`'s ed25519 signature over the payment proof message. */
function signedByAgent(agent: string, hash: string, sigB64: string | undefined): boolean {
  if (!sigB64 || !StrKey.isValidEd25519PublicKey(agent)) return false;
  try {
    return Keypair.fromPublicKey(agent).verify(Buffer.from(paymentProofMessage(hash)), Buffer.from(sigB64, "base64"));
  } catch {
    return false;
  }
}

const emitterOf = (ev: xdr.ContractEvent) => (ev.contractId ? StrKey.encodeContract(Buffer.from(ev.contractId.value)) : undefined);

/**
 * How much of the token this API charges in went from `vault` to us, from the token's own `transfer` events.
 * A vault's `agent_payment` event doesn't name a token, and its owner may have made it with a worthless one.
 */
function received(events: xdr.ContractEvent[], vault: string): bigint {
  let total = 0n;
  for (const ev of events) {
    if (emitterOf(ev) !== TOKEN) continue;
    const [name, from, to] = ev.body.v0.topics.map((t) => scValToNative(t) as unknown);
    if (name !== "transfer" || from !== vault || to !== MERCHANT) continue;
    const amount: unknown = scValToNative(ev.body.v0.data);
    if (typeof amount === "bigint") total += amount;
  }
  return total;
}

export async function verifyPayment(hash: string, sigB64?: string): Promise<VerifiedPayment> {
  const tx = await rpcServer.getTransaction(hash);
  if (tx.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new PaymentError("Transaction not found on Stellar Testnet (yet)");
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new PaymentError("Transaction failed on-chain; no payment was made");

  const ageS = checkedPaymentAge(Math.floor(Date.now() / 1000), tx.createdAt, MAX_PAYMENT_AGE_S, OLDEST_PAYMENT_S);

  let mismatch: string | undefined;
  const events = tx.events.contractEventsXdr.flat();
  for (const ev of events) {
    const vault = emitterOf(ev);
    if (!vault) continue;
    const body = ev.body.v0;
    const topics = body.topics.map((t) => scValToNative(t));
    if (topics[0] !== "agent_payment") continue;
    // Any contract can emit an event named "agent_payment": only trust ours.
    if (!(await isPolicyGuard(vault))) continue;

    const [, agent, to] = topics as [string, string, string];
    const data = scValToNative(body.data) as { amount: bigint; spent?: bigint; timestamp_ms: bigint };
    if (to !== MERCHANT) {
      mismatch = `Payment went to ${to}, expected ${MERCHANT}`;
      continue;
    }
    if (data.amount < PRICE) {
      mismatch = `Paid ${data.amount} stroops, price is ${PRICE}`;
      continue;
    }
    if (received(events, vault) < PRICE) {
      mismatch = `The vault did not send the price in the token this API takes: ${TOKEN}`;
      continue;
    }
    // Only the paying agent may redeem: a hash read off the ledger is not enough.
    if (!signedByAgent(agent, hash, sigB64)) {
      throw new PaymentError(
        "Missing or invalid X-Payment-Sig: the paying agent must sign 'orbitguard-x402:<tx hash>' (ed25519, base64)",
      );
    }
    return {
      txHash: hash,
      ledger: tx.ledger,
      vault,
      agent,
      to,
      amount: data.amount.toString(),
      sessionSpent: data.spent?.toString(),
      paidAtMs: data.timestamp_ms.toString(),
      ageSeconds: ageS,
    };
  }
  throw new PaymentError(mismatch ?? "Transaction did not include a PolicyGuard.pay to this API");
}

// ---------------------------------------------------------------- oracle
export class OracleError extends Error {}

export function checkedOracleAge(nowS: number, publishedS: number, maxAgeS: number): number {
  const ageS = nowS - publishedS;
  if (!Number.isFinite(ageS) || ageS < -CLOCK_SKEW_S) throw new OracleError("Oracle timestamp is in the future or invalid");
  if (ageS > maxAgeS) throw new OracleError(`Oracle price is stale: ${ageS}s old (max ${maxAgeS}s)`);
  return Math.max(0, ageS);
}

const XLM_ASSET = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XLM")]);

async function reflector(fn: string, ...args: xdr.ScVal[]): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(MERCHANT, "0"), { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(REFLECTOR).call(fn, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new OracleError(`Reflector ${fn}: ${sim.error}`);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

type PriceData = { price: bigint; timestamp: bigint };
const toSeconds = (t: bigint) => Number(t > 10_000_000_000n ? t / 1000n : t);

/** Live XLM/USD telemetry from Reflector, refusing stale data. */
export async function premiumSignal() {
  const [decimals, resolution, history] = (await Promise.all([
    reflector("decimals"),
    reflector("resolution"),
    reflector("prices", XLM_ASSET, xdr.ScVal.scvU32(13)),
  ])) as [number, number, PriceData[] | undefined];
  if (!history?.length) throw new OracleError("Reflector returned no XLM history");

  const scale = 10 ** Number(decimals);
  const series = [...history]
    .map((p) => ({ t: toSeconds(p.timestamp), p: Number(p.price) / scale }))
    .sort((a, b) => a.t - b.t);
  const last = series[series.length - 1];
  const prev = series.length > 1 ? series[series.length - 2] : undefined;

  const nowS = Math.floor(Date.now() / 1000);
  const resS = Number(resolution) > 10_000 ? Number(resolution) / 1000 : Number(resolution);
  const maxAgeS = 2 * resS;
  const ageS = checkedOracleAge(nowS, last.t, maxAgeS);

  const rets = series.slice(1).map((x, i) => Math.log(x.p / series[i].p));
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length > 1 ? rets.length - 1 : 1));
  const volatility1hPct = rets.length ? sd * Math.sqrt(3600 / resS) * 100 : null;
  const changePct = prev ? ((last.p - prev.p) / prev.p) * 100 : null;
  const hi = Math.max(...series.map((s) => s.p));
  const lo = Math.min(...series.map((s) => s.p));

  return {
    pair: "XLM/USD",
    price: last.p,
    previousPrice: prev?.p ?? null,
    changePct,
    volatility1hPct,
    rangePct: ((hi - lo) / lo) * 100,
    series,
    oracle: { name: "Reflector (SEP-40)", contractId: REFLECTOR, resolutionSeconds: resS },
    publishedAt: new Date(last.t * 1000).toISOString(),
    ageSeconds: ageS,
    maxAgeSeconds: maxAgeS,
    fresh: true,
  };
}
