/**
 * Signing in on a new device: the server finds the passkey's account and vaults
 * from the ledger. Only the network is replaced.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { Account, Address, Contract, hash, Keypair, nativeToScVal, Operation, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";

process.env.DEPLOYER_SECRET = Keypair.random().secret();
process.env.RELAYER_SECRET = Keypair.random().secret();
process.env.AGENT_SECRET = Keypair.random().secret();
const { relayerKp, SMART_ACCOUNT_WASM_HASH } = await import("../src/config.js");
const { deployedAddress, lookupAccount, nextVaultSalt, vaultsOf } = await import("../src/accounts.js");
const { NETWORK_PASSPHRASE, rpcServer } = await import("../../agent/src/stellar.js");

const CREDENTIAL = "0a".repeat(20);
const SALT = hash(Buffer.from(CREDENTIAL, "hex"));
const DEPLOYER = Keypair.fromRawEd25519Seed(hash(Buffer.from("openzeppelin-smart-account-kit"))).publicKey();
const ACCOUNT = deployedAddress(DEPLOYER, SALT);
const LEDGER = 500;
const TX = "cd".repeat(32);

/** A ledger on which exactly these contracts exist. The first `drops` reads lose their connection. */
function ledgerWith(ids: string[], drops = 0) {
  const known = new Set(ids.map((id) => new Contract(id).getFootprint().toXDR("base64")));
  return mock.method(rpcServer, "getLedgerEntries", async (...keys: xdr.LedgerKey[]) => {
    if (drops-- > 0) throw new Error("fetch failed");
    return { latestLedger: 900, entries: keys.filter((k) => known.has(k.toXDR("base64"))).map((key) => ({ key, lastModifiedLedgerSeq: LEDGER })) };
  });
}

/** Horizon's list of relayer transactions: one that creates an account with this salt. */
function horizonWith(salt: Buffer, successful = true) {
  const envelope = new TransactionBuilder(new Account(relayerKp.publicKey(), "1"), { fee: "100", networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(
      Operation.createCustomContract({ address: new Address(DEPLOYER), wasmHash: Buffer.from(SMART_ACCOUNT_WASM_HASH, "hex"), salt }),
    )
    .setTimeout(0)
    .build()
    .toXDR();
  mock.method(globalThis, "fetch", async () =>
    Response.json({ _embedded: { records: [{ hash: TX, ledger: LEDGER, successful, envelope_xdr: envelope }] } }),
  );
  mock.method(rpcServer, "getLatestLedger", async () => ({ sequence: 900 }));
}

const vaultAt = async (owner: string) => deployedAddress(relayerKp.publicKey(), await nextVaultSalt(owner));
afterEach(() => mock.restoreAll());

test("a passkey's account is found with the transaction that created it", async () => {
  ledgerWith([ACCOUNT]);
  horizonWith(Buffer.from(SALT));
  const found = await lookupAccount(CREDENTIAL);
  assert.equal(found?.contracts[0]?.contract_id, ACCOUNT);
  assert.equal(found?.contracts[0]?.creation_transaction_hash, TX);
  assert.equal(found?.indexed_through_ledger, 900);
});

test("a dropped connection is tried again", async () => {
  ledgerWith([ACCOUNT], 2);
  horizonWith(Buffer.from(SALT));
  assert.equal((await lookupAccount(CREDENTIAL))?.contracts[0]?.contract_id, ACCOUNT);
});

test("a network that stays down is reported, not mistaken for a missing account", async () => {
  ledgerWith([ACCOUNT], 99);
  await assert.rejects(lookupAccount(CREDENTIAL), /fetch failed/);
});

test("an unknown passkey has no account", async () => {
  ledgerWith([]);
  assert.equal(await lookupAccount(CREDENTIAL), null);
});

test("somebody else's or a failed creation is not accepted as this account's", async () => {
  ledgerWith([ACCOUNT]);
  horizonWith(Buffer.alloc(32, 7));
  assert.equal(await lookupAccount(CREDENTIAL), null);
  mock.restoreAll();
  ledgerWith([ACCOUNT]);
  horizonWith(Buffer.from(SALT), false);
  assert.equal(await lookupAccount(CREDENTIAL), null);
});

test("vaults come back newest first, without the ones given away", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    ledgerWith(ids);
    ids.push(await vaultAt(ACCOUNT));
    mock.restoreAll();
  }
  assert.equal(new Set(ids).size, 3);
  ledgerWith(ids);
  mock.method(rpcServer, "simulateTransaction", async (tx: { operations: { func: xdr.HostFunction }[] }) => {
    const func = tx.operations[0]!.func;
    assert.ok(func.type === "hostFunctionTypeInvokeContract");
    const id = Address.fromScAddress(func.invokeContract.contractAddress).toString();
    const owner = id === ids[1] ? relayerKp.publicKey() : ACCOUNT;
    return { transactionData: {}, result: { retval: nativeToScVal(owner, { type: "address" }) } };
  });
  assert.deepEqual(await vaultsOf(ACCOUNT), [ids[2], ids[0]]);
});

test("each owner has their own vault addresses", async () => {
  ledgerWith([]);
  assert.notEqual(await vaultAt(ACCOUNT), await vaultAt(Keypair.random().publicKey()));
});

test("a locked vault is found by its owner, and the two kinds of vault are never mixed up", async () => {
  ledgerWith([]);
  const locked = deployedAddress(relayerKp.publicKey(), await nextVaultSalt(ACCOUNT, "signed-vault"));
  const allowance = await vaultAt(ACCOUNT);
  assert.notEqual(locked, allowance);
  mock.restoreAll();
  ledgerWith([locked, allowance]);
  mock.method(rpcServer, "simulateTransaction", async () => ({ transactionData: {}, result: { retval: nativeToScVal(ACCOUNT, { type: "address" }) } }));
  assert.deepEqual(await vaultsOf(ACCOUNT, "signed-vault"), [locked]);
  assert.deepEqual(await vaultsOf(ACCOUNT), [allowance]);
  const second = deployedAddress(relayerKp.publicKey(), await nextVaultSalt(ACCOUNT, "signed-vault"));
  assert.notEqual(second, locked);
});
