/** Sign in with phone: who may do what on the link between a computer and a phone. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";

for (const name of ["DEPLOYER_SECRET", "RELAYER_SECRET", "AGENT_SECRET"]) process.env[name] = Keypair.random().secret();
process.env.AUTH_DOMAIN = "robproof.test";
const { challenge, prove } = await import("../src/ownerProof.js");
const { answerAsk, approveLink, askPhone, claimAsk, dropAsk, endLink, linkCode, LinkError, readLink, refuseLink, startLink } = await import("../src/phoneLink.js");
const { NETWORK_PASSPHRASE, rpcServer } = await import("../../agent/src/stellar.js");

const owner = Keypair.random();
const HASH = "ab".repeat(32);
const refused = (status: number) => (e: unknown) => e instanceof LinkError && e.status === status;
const bearer = (key: string) => `Bearer ${key}`;

/** A real one-hour pass, from a real signed challenge. Only the account's entry on the ledger is made up. */
async function passFor(kp: Keypair) {
  mock.method(rpcServer, "getAccountEntry", async () => ({ thresholds: { toBytes: () => Buffer.from([1, 0, 0, 0]) }, signers: [] }));
  const asked = (await challenge(kp.publicKey())) as { transaction: string };
  const tx = TransactionBuilder.fromXDR(asked.transaction, NETWORK_PASSPHRASE) as Transaction;
  tx.sign(kp);
  const { token } = await prove({ transaction: tx.toXDR() });
  return { token, until: Date.now() + 3_000_000 };
}
async function linked() {
  const { id, key } = startLink();
  const phone = approveLink(id, await passFor(owner)).key;
  return { id, computer: bearer(key), phone: bearer(phone) };
}

test("a phone that proves its account signs the computer in", async () => {
  const { id, key, code } = startLink();
  assert.match(code, /^\d{4}$/);
  assert.deepEqual(linkCode(id), { code });
  assert.deepEqual(readLink(id, bearer(key)), { status: "waiting" });
  const pass = await passFor(owner);
  approveLink(id, pass);
  const seen = readLink(id, bearer(key)) as { status: string; address: string; pass: { token: string } };
  assert.equal(seen.status, "linked");
  assert.equal(seen.address, owner.publicKey());
  assert.equal(seen.pass.token, pass.token);
});

test("a phone that proves nothing is refused, and the code still works", () => {
  const { id, key } = startLink();
  for (const body of [undefined, {}, { token: "made-up", until: Date.now() + 1000 }]) assert.throws(() => approveLink(id, body), refused(403));
  assert.deepEqual(readLink(id, bearer(key)), { status: "waiting" });
});

test("a code works once", async () => {
  const { id } = await linked();
  assert.throws(() => linkCode(id), refused(410));
  const other = await passFor(Keypair.random());
  assert.throws(() => approveLink(id, other), refused(410));
});

test("refusing on the phone tells the computer, and the code is spent", async () => {
  const { id, key } = startLink();
  refuseLink(id);
  assert.deepEqual(readLink(id, bearer(key)), { status: "refused" });
  const pass = await passFor(owner);
  assert.throws(() => approveLink(id, pass), refused(410));
});

test("the QR code alone reads nothing and asks for nothing", async () => {
  const { id } = await linked();
  for (const header of [undefined, "", bearer(id), bearer("guess")]) {
    assert.throws(() => readLink(id, header), refused(404));
    assert.throws(() => askPhone(id, header, { action: "x" }), refused(404));
    assert.throws(() => endLink(id, header), refused(404));
  }
});

test("a request goes to the phone and its answer comes back", async () => {
  const { id, computer, phone } = await linked();
  const { n } = askPhone(id, computer, { action: "deposit" });
  assert.deepEqual(readLink(id, phone), { ask: { n, action: "deposit" } });
  claimAsk(id, phone, n);
  assert.deepEqual(readLink(id, phone), { ask: null });
  answerAsk(id, phone, n, { ok: true, hash: HASH });
  assert.deepEqual((readLink(id, computer) as { ask: unknown }).ask, { n, state: "answered", answer: { ok: true, hash: HASH } });
  assert.throws(() => answerAsk(id, phone, n, { ok: true, hash: HASH }), refused(409));
});

test("neither end can play the other", async () => {
  const { id, computer, phone } = await linked();
  const { n } = askPhone(id, computer, { action: "deposit" });
  assert.throws(() => claimAsk(id, computer, n), refused(403));
  assert.throws(() => answerAsk(id, computer, n, { ok: true, hash: HASH }), refused(403));
  assert.throws(() => askPhone(id, phone, { action: "deposit" }), refused(403));
});

test("a request that was taken back or replaced can't be signed", async () => {
  const { id, computer, phone } = await linked();
  const first = askPhone(id, computer, { action: "one" }).n;
  assert.deepEqual(dropAsk(id, computer, first), { dropped: true });
  assert.throws(() => claimAsk(id, phone, first), refused(409));
  const second = askPhone(id, computer, { action: "two" }).n;
  const third = askPhone(id, computer, { action: "three" }).n;
  assert.throws(() => claimAsk(id, phone, second), refused(409));
  claimAsk(id, phone, third);
  assert.deepEqual(dropAsk(id, computer, third), { dropped: false });
  assert.throws(() => askPhone(id, computer, { action: "four" }), refused(409));
});

test("an answer can't hand over a pass for another account", async () => {
  const { id, computer, phone } = await linked();
  const { n } = askPhone(id, computer, { action: "prove" });
  claimAsk(id, phone, n);
  const foreign = await passFor(Keypair.random());
  assert.throws(() => answerAsk(id, phone, n, { ok: true, pass: foreign }), refused(403));
  const own = await passFor(owner);
  answerAsk(id, phone, n, { ok: true, pass: own });
});

test("either end can end it, and an unused code runs out", async () => {
  const { id, computer, phone } = await linked();
  endLink(id, phone);
  assert.throws(() => readLink(id, computer), refused(404));
  const waiting = startLink();
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 5 * 60_000 + 1 });
  try {
    assert.throws(() => linkCode(waiting.id), refused(404));
  } finally {
    mock.timers.reset();
  }
});

test("an oversized or missing request is refused", async () => {
  const { id, computer } = await linked();
  for (const body of [undefined, {}, { action: 5 }, { action: "x".repeat(8_001) }]) assert.throws(() => askPhone(id, computer, body), refused(400));
});
