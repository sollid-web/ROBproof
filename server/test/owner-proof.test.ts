/**
 * The server runs its agent on a personal vault only for the vault's owner.
 * Only the RPC is replaced: challenges, signatures and sessions are the real code.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Address, inspectAuthEntry, Keypair, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { Request, Response } from "express";

const VAULT_WASM = Buffer.from("policy guard wasm");
const LOCKED_WASM = Buffer.from("signed vault wasm");
const EARLIER_VAULT_WASM = Buffer.from("policy guard wasm, one build earlier");
const EARLIER_LOCKED_WASM = Buffer.from("signed vault wasm, one build earlier");
const WEB_AUTH_WASM = Buffer.from("web auth wasm");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
for (const name of ["DEPLOYER_SECRET", "RELAYER_SECRET", "AGENT_SECRET"]) process.env[name] = Keypair.random().secret();
process.env.POLICY_GUARD_WASM_HASH = sha256(VAULT_WASM);
process.env.POLICY_GUARD_ACCEPTED_WASM_HASHES = sha256(EARLIER_VAULT_WASM);
process.env.SIGNED_VAULT_WASM_HASH = sha256(LOCKED_WASM);
process.env.SIGNED_VAULT_ACCEPTED_WASM_HASHES = sha256(EARLIER_LOCKED_WASM);
process.env.LLM_DAILY_RUNS = "3";
process.env.LLM_DAILY_RUNS_PER_VISITOR = "2";
process.env.WEB_AUTH_WASM_HASH = sha256(WEB_AUTH_WASM);
process.env.AUTH_DOMAIN = "robproof.test";

const contractId = (fill: number) => StrKey.encodeContract(Buffer.alloc(32, fill));
const VAULT = contractId(1);
const LOCKED_VAULT = contractId(2);
const DEMO_LOCKED_VAULT = contractId(3);
const PASSKEY = contractId(4);
const EARLIER_VAULT = contractId(5);
const EARLIER_LOCKED_VAULT = contractId(6);
process.env.SIGNED_VAULT_CONTRACT_ID = DEMO_LOCKED_VAULT;

const { relayerKp, WEB_AUTH_CONTRACT } = await import("../src/config.js");
const { challenge, NotProven, prove, signedInAs } = await import("../src/ownerProof.js");
const { handleControl, takeLlmRun } = await import("../src/control.js");
const { DEMO_VAULT, NETWORK_PASSPHRASE, rpcServer } = await import("../../agent/src/stellar.js");

const owner = Keypair.random();
const stranger = Keypair.random();
const refused = (e: unknown) => e instanceof NotProven;

// ------------------------------------------------------------------ the ledger
/** Who owns every vault, what the web-auth contract's code is, and what an account's keys weigh. */
let ledger: { vaultOwner: string; webAuthWasm: Buffer; masterWeight: number; medium: number };

/** What Stellar records for `web_auth_verify`: one unsigned entry for the server and one for the passkey's account. */
const recorded = (args: xdr.InvokeContractArgs) =>
  [relayerKp.publicKey(), PASSKEY].map(
    (who, i) =>
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
          new xdr.SorobanAddressCredentials({
            address: new Address(who).toScAddress(),
            nonce: BigInt(i + 1),
            signatureExpirationLedger: 0,
            signature: xdr.ScVal.scvVoid(),
          }),
        ),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(args),
          subInvocations: [],
        }),
      }),
  );

const FINGERPRINT = xdr.ScVal.scvSymbol("approved_with_the_right_passkey");
const isApproved = (e: xdr.SorobanAuthorizationEntry) => inspectAuthEntry(e).signers[0]?.rawSignature.equals(FINGERPRINT);

function answer(tx: Transaction, mode?: string) {
  const op = tx.operations[0];
  assert.ok(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
  const call = op.func.invokeContract;
  if (call.functionName.toString() === "owner") return { result: { auth: [], retval: new Address(ledger.vaultOwner).toScVal() } };
  assert.equal(Address.fromScAddress(call.contractAddress).toString(), WEB_AUTH_CONTRACT);
  if (mode !== "enforce") return { latestLedger: 100, result: { auth: recorded(call), retval: xdr.ScVal.scvVoid() } };
  // The network checks every signature against this exact call.
  const signed = (op.auth ?? []).filter((e) => {
    const { function: fn } = e.rootInvocation;
    return fn.type === "sorobanAuthorizedFunctionTypeContractFn" && fn.contractFn.equals(call);
  });
  const by = (who: string) => signed.find((e) => inspectAuthEntry(e).address === who);
  const server = by(relayerKp.publicKey());
  const client = by(PASSKEY);
  return server && inspectAuthEntry(server).signed && client && isApproved(client) ? { result: { auth: [], retval: xdr.ScVal.scvVoid() } } : { error: "HostError: Error(Auth, InvalidAction)" };
}

beforeEach(() => {
  ledger = { vaultOwner: owner.publicKey(), webAuthWasm: WEB_AUTH_WASM, masterWeight: 1, medium: 0 };
  mock.method(console, "error", () => {});
  mock.method(rpcServer, "simulateTransaction", async (tx: Transaction, _resources: unknown, mode?: string) => answer(tx, mode));
  mock.method(rpcServer, "getContractWasmByContractId", async (id: string) => {
    if (id === WEB_AUTH_CONTRACT) return ledger.webAuthWasm;
    if (id === EARLIER_VAULT) return EARLIER_VAULT_WASM;
    if (id === EARLIER_LOCKED_VAULT) return EARLIER_LOCKED_WASM;
    return id === LOCKED_VAULT || id === DEMO_LOCKED_VAULT ? LOCKED_WASM : VAULT_WASM;
  });
  mock.method(rpcServer, "getAccountEntry", async () => ({ thresholds: { toBytes: () => new Uint8Array([ledger.masterWeight, 0, ledger.medium, 0]) }, signers: [] }));
  // Stops every run at its first own transaction, so an allowed run ends at once and moves nothing.
  mock.method(rpcServer, "getAccount", async () => {
    throw new Error("no network in this test");
  });
});
afterEach(() => mock.restoreAll());

// ------------------------------------------------------------------ what a wallet and a passkey send back
async function walletProof(account: Keypair, signer = account) {
  const asked = await challenge(account.publicKey());
  assert.ok("transaction" in asked);
  const tx = TransactionBuilder.fromXDR(asked.transaction, NETWORK_PASSPHRASE);
  tx.sign(signer);
  return { transaction: tx.toXDR() };
}

async function passkeyProof(signature: xdr.ScVal = FINGERPRINT) {
  const asked = await challenge(PASSKEY);
  assert.ok("authorization_entries" in asked);
  return {
    authorization_entries: asked.authorization_entries.map((b64) => {
      const e = xdr.SorobanAuthorizationEntry.fromXDR(b64, "base64");
      if (e.credentials.type !== "sorobanCredentialsAddressV2" || inspectAuthEntry(e).address !== PASSKEY) return b64;
      const { address, nonce } = e.credentials.addressV2;
      const credentials = xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({ address, nonce, signatureExpirationLedger: 150, signature }));
      return new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: e.rootInvocation }).toXDR("base64");
    }),
  };
}

const signIn = async (who: Keypair) => (await prove(await walletProof(who))).token;

test("a wallet proves its address by signing the challenge", async () => {
  assert.equal(signedInAs(`Bearer ${await signIn(owner)}`), owner.publicKey());
});

test("a passkey proves its account by approving the challenge", async () => {
  const { token } = await prove(await passkeyProof());
  assert.equal(signedInAs(`Bearer ${token}`), PASSKEY);
});

test("a proof signed with another key is refused", async () => {
  await assert.rejects(prove(await walletProof(owner, stranger)), refused);
  await assert.rejects(prove(await passkeyProof(xdr.ScVal.scvVoid())), refused);
  await assert.rejects(prove(await passkeyProof(xdr.ScVal.scvSymbol("another_passkey"))), refused);
});

test("a proof works once", async () => {
  for (const proof of [await walletProof(owner), await passkeyProof()]) {
    await prove(proof);
    await assert.rejects(prove(proof), refused);
  }
});

test("a challenge this server didn't make is refused", async () => {
  const { WebAuth } = await import("@stellar/stellar-sdk");
  const own = TransactionBuilder.fromXDR(WebAuth.buildChallengeTx(stranger, stranger.publicKey(), "robproof.test", 300, NETWORK_PASSPHRASE, "robproof.test"), NETWORK_PASSPHRASE);
  await assert.rejects(prove({ transaction: own.toXDR() }), refused);
  for (const junk of [{}, { transaction: "junk" }, { authorization_entries: ["junk"] }, { authorization_entries: [] }, null]) await assert.rejects(prove(junk), refused);
});

test("a wallet whose own key was switched off, or that needs more signers, is refused", async () => {
  ledger.masterWeight = 0;
  await assert.rejects(prove(await walletProof(owner)), refused);
  Object.assign(ledger, { masterWeight: 1, medium: 2 });
  await assert.rejects(prove(await walletProof(owner)), refused);
});

test("no passkey is accepted once the web-auth contract's code has changed", async () => {
  const proof = await passkeyProof();
  ledger.webAuthWasm = Buffer.from("other code");
  await assert.rejects(prove(proof));
  await assert.rejects(challenge(PASSKEY));
});

test("a session ends after an hour, and made-up sessions don't count", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const token = await signIn(owner);
  mock.timers.tick(59 * 60_000);
  assert.equal(signedInAs(`Bearer ${token}`), owner.publicKey());
  mock.timers.tick(2 * 60_000);
  assert.equal(signedInAs(`Bearer ${token}`), undefined);
  mock.timers.reset();
  for (const header of [undefined, "", "Bearer", "Bearer nonsense", owner.publicKey()]) assert.equal(signedInAs(header), undefined);
});

// ------------------------------------------------------------------ running the agent
async function run(action: string, vault: string, token?: string) {
  const out = { status: 200, body: "", error: "" };
  const res = {
    status: (n: number) => ((out.status = n), res),
    json: (b: { error?: string }) => ((out.error = b.error ?? ""), res),
    setHeader: () => res,
    flushHeaders: () => {},
    write: (s: string) => ((out.body += s), true),
    end: () => res,
    on: () => res,
  };
  const req = { params: { action }, body: { vault }, header: () => token && `Bearer ${token}` };
  await handleControl(req as unknown as Request, res as unknown as Response);
  return out;
}

for (const [kind, vault, action] of [
  ["allowance", VAULT, "reset"],
  ["locked", LOCKED_VAULT, "rob"],
] as const) {
  test(`the owner of a personal ${kind} vault can run the agent on it`, async () => {
    const r = await run(action, vault, await signIn(owner));
    assert.equal(r.status, 200);
    assert.match(r.body, /"type":"done"/);
  });

  test(`nobody else can run the agent on a personal ${kind} vault`, async () => {
    const without = await run(action, vault);
    assert.equal(without.status, 401);
    const other = await run(action, vault, await signIn(stranger));
    assert.equal(other.status, 403);
    assert.match(other.error, /someone else/);
    assert.equal(without.body + other.body, "");
  });
}

test("vaults made from an earlier build keep working for their owner", async () => {
  const token = await signIn(owner);
  for (const [action, vault] of [["reset", EARLIER_VAULT], ["rob", EARLIER_LOCKED_VAULT]] as const) {
    const r = await run(action, vault, token);
    assert.equal(r.status, 200, r.error);
    assert.match(r.body, /"type":"done"/);
    assert.equal((await run(action, vault)).status, 401);
  }
});

test("one kind of vault is not taken for the other", async () => {
  const token = await signIn(owner);
  for (const [action, vault] of [["reset", LOCKED_VAULT], ["reset", EARLIER_LOCKED_VAULT], ["rob", VAULT], ["rob", EARLIER_VAULT]] as const) {
    assert.equal((await run(action, vault, token)).status, 400);
  }
});

test("a vault that changed hands follows the ledger", async () => {
  const token = await signIn(owner);
  ledger.vaultOwner = stranger.publicKey();
  assert.equal((await run("reset", VAULT, token)).status, 403);
});

test("the two demo vaults need no sign-in, but only for their own tests", async () => {
  for (const [action, vault] of [["reset", DEMO_VAULT], ["rob", DEMO_LOCKED_VAULT]] as const) {
    const r = await run(action, vault);
    assert.equal(r.status, 200);
    assert.match(r.body, /"type":"done"/);
  }
});

test("AI runs stop at the visitor's limit, then at everyone's, and start again the next day", () => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1, 12) });
  assert.deepEqual([takeLlmRun("a"), takeLlmRun("a")], [undefined, undefined]);
  assert.match(takeLlmRun("a") ?? "", /this visitor used their/);
  assert.equal(takeLlmRun("b"), undefined, "a refused run doesn't count");
  assert.match(takeLlmRun("c") ?? "", /today's \d+ runs are used/);
  mock.timers.tick(24 * 3_600_000);
  assert.equal(takeLlmRun("a"), undefined);
  mock.timers.reset();
});
