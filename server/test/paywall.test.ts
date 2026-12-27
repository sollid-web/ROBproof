/**
 * The paid API gives its data only for a real payment in the token it charges in.
 * Only the RPC is replaced: the events are read, matched and checked by the real code.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, mock, test } from "node:test";
import { Address, Keypair, nativeToScVal, rpc, StrKey, xdr } from "@stellar/stellar-sdk";

const ALLOWANCE_WASM = Buffer.from("policy guard wasm");
const LOCKED_WASM = Buffer.from("signed vault wasm");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
process.env.DEPLOYER_SECRET = Keypair.random().secret();
process.env.RELAYER_SECRET = Keypair.random().secret();
process.env.POLICY_GUARD_ACCEPTED_WASM_HASHES = sha256(ALLOWANCE_WASM);
process.env.SIGNED_VAULT_WASM_HASH = sha256(LOCKED_WASM);
const { MERCHANT, PRICE } = await import("../src/config.js");
const { checkedOracleAge, checkedPaymentAge, OracleError, PaymentError, verifyPayment } = await import("../src/paywall.js");
const { paymentProofMessage, rpcServer, TOKEN } = await import("../../agent/src/stellar.js");

const contractId = (fill: number) => StrKey.encodeContract(Buffer.alloc(32, fill));
const VAULTS = { allowance: contractId(1), locked: contractId(2) };
const WORTHLESS_TOKEN = contractId(3);
const HASH = "ab".repeat(32);
const agent = Keypair.random();
const stranger = Keypair.random().publicKey();

// ------------------------------------------------------------------ what a payment leaves on the ledger
const address = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const event = (contract: string, name: string, about: xdr.ScVal[], data: xdr.ScVal) =>
  ({ contractId: { value: StrKey.decodeContract(contract) }, body: { v0: { topics: [xdr.ScVal.scvSymbol(name), ...about], data } } }) as unknown as xdr.ContractEvent;

/** The vault's own report of a payment. It doesn't say which token was sent. */
const reported = (vault: string, amount = PRICE) =>
  event(
    vault,
    "agent_payment",
    [address(agent.publicKey()), address(MERCHANT)],
    nativeToScVal({ amount, timestamp_ms: 1n }, { type: { amount: ["symbol", "i128"], timestamp_ms: ["symbol", "u64"] } }),
  );
/** The token's report of money that moved. */
const moved = (token: string, from: string, to = MERCHANT, amount = PRICE) =>
  event(token, "transfer", [address(from), address(to), nativeToScVal("native", { type: "string" })], i128(amount));

function redeem(...events: xdr.ContractEvent[]) {
  mock.method(rpcServer, "getContractWasmByContractId", async (id: string) => {
    if (id === VAULTS.allowance) return ALLOWANCE_WASM;
    if (id === VAULTS.locked) return LOCKED_WASM;
    throw new Error("not a vault");
  });
  mock.method(rpcServer, "getTransaction", async () => ({
    status: rpc.Api.GetTransactionStatus.SUCCESS,
    createdAt: Math.floor(Date.now() / 1000),
    ledger: 7,
    events: { contractEventsXdr: [events] },
  }));
  return verifyPayment(HASH, Buffer.from(agent.sign(Buffer.from(paymentProofMessage(HASH)))).toString("base64"));
}
afterEach(() => mock.restoreAll());

for (const [kind, vault] of Object.entries(VAULTS)) {
  test(`a payment from the ${kind} vault in the right token is accepted`, async () => {
    const paid = await redeem(moved(TOKEN, vault), reported(vault));
    assert.equal(paid.vault, vault);
    assert.equal(paid.agent, agent.publicKey());
    assert.equal(paid.amount, PRICE.toString());
  });

  test(`a payment from the ${kind} vault that holds another token is refused`, async () => {
    await assert.rejects(redeem(moved(WORTHLESS_TOKEN, vault), reported(vault)), (e) => e instanceof PaymentError && /token this API takes/.test(e.message));
  });
}

test("a little of the right token next to a worthless payment is not enough", async () => {
  const vault = VAULTS.allowance;
  await assert.rejects(redeem(moved(TOKEN, vault, MERCHANT, PRICE - 1n), moved(WORTHLESS_TOKEN, vault), reported(vault)), PaymentError);
});

test("the right token has to go from that vault to this API", async () => {
  const vault = VAULTS.allowance;
  await assert.rejects(redeem(moved(TOKEN, vault, stranger), moved(WORTHLESS_TOKEN, vault), reported(vault)), PaymentError);
  await assert.rejects(redeem(moved(TOKEN, stranger), moved(WORTHLESS_TOKEN, vault), reported(vault)), PaymentError);
});


test("future oracle timestamps are rejected", () => {
  assert.throws(() => checkedOracleAge(1_000, 1_001, 600), OracleError);
});

test("oracle freshness boundary is inclusive", () => {
  assert.equal(checkedOracleAge(1_000, 400, 600), 600);
  assert.throws(() => checkedOracleAge(1_000, 399, 600), OracleError);
});


test("future-dated payment transactions are rejected", () => {
  assert.throws(() => checkedPaymentAge(1_000, 1_001, 300), PaymentError);
});

test("payment age accepts the exact maximum and rejects older receipts", () => {
  assert.equal(checkedPaymentAge(1_000, 700, 300), 300);
  assert.throws(() => checkedPaymentAge(1_000, 699, 300), PaymentError);
});
