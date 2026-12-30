/** Testnet as two demo vaults would answer it: it pays the shop, and refuses strangers, big swaps and unsigned calls. */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { Account, Address, nativeToScVal, scValToNative, SorobanDataBuilder, type Transaction, xdr } from "@stellar/stellar-sdk";
import { env, rpcServer, TOKEN } from "../src/stellar.js";

const XLM = 10_000_000n;
const SHOP = env("MERCHANT_PUBLIC");

/** Returns every transaction that was sent. `lost`: nobody ever hears what became of them. `waitMs`: the owner's wait, with a payment made just now. Undo it with mock.restoreAll(). */
export function fakeLedger({ lost = false, waitMs = 0 } = {}) {
  const sent: { fn: string; args: unknown[] }[] = [];
  const results = new Map<string, object>();
  let left = 25n * XLM;
  const called = (tx: Transaction) => {
    const op = tx.operations[0];
    assert.ok(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
    const { functionName, args, contractAddress } = op.func.invokeContract;
    return { fn: functionName.toString(), args: args.map((a) => scValToNative(a)), contract: Address.fromScAddress(contractAddress).toString() };
  };
  const stub = (name: string, fn: unknown) => mock.method(rpcServer as unknown as Record<string, () => unknown>, name, fn as () => unknown);
  const refuse = (fn: string, args: unknown[]) => (["withdraw", "sign_payment", "transfer_ownership"].includes(fn) ? 0 : fn === "pay" && args[1] !== SHOP ? 11 : fn === "swap" ? 4 : undefined);
  const policy = { max_spend: 5n * XLM, cooldown_ms: BigInt(waitMs), spent: 0n, last_payment_ms: waitMs ? BigInt(Date.now()) : 0n, last_swap_ms: 0n, payees: [new Address(SHOP)] };
  stub("getAccount", async (id: string) => new Account(id, "100"));
  stub("simulateTransaction", async (tx: Transaction) => {
    const { fn, contract } = called(tx);
    const value = fn === "balance" ? nativeToScVal(contract === TOKEN ? left : 0n, { type: "i128" }) : fn === "get_policy" ? nativeToScVal(policy) : fn === "count" ? nativeToScVal(0n, { type: "u64" }) : fn === "payments" ? nativeToScVal([]) : xdr.ScVal.scvVoid();
    return { result: { retval: value }, transactionData: new SorobanDataBuilder().setResourceFee(5000), minResourceFee: "5000" };
  });
  stub("prepareTransaction", async (tx: Transaction) => {
    const { fn, args } = called(tx);
    const code = refuse(fn, args);
    if (code) throw new Error(`HostError: Error(Contract, #${code})`);
    return tx;
  });
  stub("sendTransaction", async (tx: Transaction) => {
    const { fn, args } = called(tx);
    sent.push({ fn, args });
    const hash = Buffer.from(tx.hash()).toString("hex");
    const code = refuse(fn, args);
    if (code === undefined) {
      left -= args[2] as bigint;
      results.set(hash, { ledger: 7, createdAt: 1, status: "SUCCESS", returnValue: nativeToScVal(XLM, { type: "i128" }) });
    } else {
      const error = code ? { type: "sceContract", contractCode: code } : { type: "sceAuth" };
      results.set(hash, { ledger: 7, createdAt: 1, status: "FAILED", diagnosticEventsXdr: [{ event: { body: { v0: { topics: [{ type: "scvError", error }], data: { type: "scvVoid" } } } } }], resultXdr: { result: { type: "txFailed" } } });
    }
    return { status: "PENDING", hash };
  });
  stub("pollTransaction", async (hash: string) => (lost ? { status: "NOT_FOUND" } : results.get(hash)));
  return sent;
}
