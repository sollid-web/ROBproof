/**
 * The paid API gives its data only for a real payment in the token it charges in.
 * Only the RPC is replaced: the events are read, matched and checked by the real code.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const { checkedOracleAge, checkedPaymentAge, OracleError, PaymentError, readHistory, verifyPayment } = await import("../src/paywall.js");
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

test("a price or payment from the future is refused, but a clock a few seconds out is not", () => {
  for (const [check, Refused] of [[checkedOracleAge, OracleError], [checkedPaymentAge, PaymentError]] as const) {
    assert.throws(() => check(1_000, 1_031, 300), Refused);
    assert.throws(() => check(1_000, NaN, 300), Refused);
    assert.equal(check(1_000, 1_005, 300), 0);
  }
});

test("a price or payment is good up to its exact age limit", () => {
  for (const [check, Refused] of [[checkedOracleAge, OracleError], [checkedPaymentAge, PaymentError]] as const) {
    assert.equal(check(1_000, 700, 300), 300);
    assert.throws(() => check(1_000, 699, 300), Refused);
  }
});

test("without a list of spent receipts, only payments made since the start count", () => {
  assert.equal(checkedPaymentAge(1_000, 900, 300, 900), 100);
  assert.throws(() => checkedPaymentAge(1_000, 899, 300, 900), PaymentError);
});

test("only a complete list of spent receipts counts as history", () => {
  const dir = mkdtempSync(join(tmpdir(), "robproof-"));
  const file = join(dir, "used-payments.json");
  mock.method(console, "error", () => {});
  try {
    assert.equal(readHistory(file), undefined, "no file");
    for (const [text, expected] of [["[]", []], [JSON.stringify([HASH]), [HASH]], ["", undefined], ['["short"]', undefined], ["{}", undefined]] as const) {
      writeFileSync(file, text);
      assert.deepEqual(readHistory(file), expected, text);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
