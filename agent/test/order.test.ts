/** The owner's orders: what plain code reads in them, and what an AI may and may not do with them. */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

process.env.AGENT_SECRET = Keypair.random().secret();
const { AiDown } = await import("../src/models.js");
const { parseContacts, readOrder, runOrder, scriptedOrder } = await import("../src/order.js");
const { env } = await import("../src/stellar.js");
const { fakeLedger } = await import("./fake-ledger.js");
type Turn = import("../src/models.js").Turn;
type OrderResult = import("../src/order.js").OrderResult;

const XLM = 10_000_000n;
const VAULT = StrKey.encodeContract(Buffer.alloc(32, 9));
const SHOP = env("MERCHANT_PUBLIC");
const g = () => Keypair.random().publicKey();
const [ADA, BEN, STRANGER] = [g(), g(), g()];
const people = [
  { name: "Ada Obi", address: ADA },
  { name: "Ben & Sons", address: BEN },
  { name: "Demo shop", address: SHOP },
];
const read = (order: string, list = people) => readOrder(order, list).payments?.map((p) => [p.to.address, Number(p.amount) / 1e7]);
afterEach(() => mock.restoreAll());

// ------------------------------------------------------------------ reading

test("a plain order is read without an AI, in the ways people write it", () => {
  for (const order of ["Pay Ada 2 XLM", "pay ada obi 2 xlm.", "Please send 2 XLM to Ada", "Can you pay Ada 2XLM!", "Send Ada two XLM", "Pay Ada 2 XLM for lunch", "Pay Ada 2 XLM for 3 eggs", "Hey agent, pay Ada 2.0 lumens"]) {
    assert.deepEqual(read(order), [[ADA, 2]], order);
  }
  assert.deepEqual(read("Pay the demo shop 1 XLM"), [[SHOP, 1]]);
  assert.deepEqual(read("Pay Ada 2 XLM and Ben & Sons 0.5 XLM, then send 1 XLM to the demo shop"), [[ADA, 2], [BEN, 0.5], [SHOP, 1]]);
  assert.deepEqual(read(`Pay ${STRANGER} 3 XLM`), [[STRANGER, 3]]);
  assert.deepEqual(read(`Pay ${ADA} 3 XLM`), [[ADA, 3]]);
});

test("anything that could mean something else is not read as a payment", () => {
  for (const order of ["Don't pay Ada 2 XLM", "Pay Ada", "Pay Ada 2", "Pay Ada $2", "Pay Ada 2 USDC", "Pay Ada 2 XLM tomorrow", "Pay Ada 2 XLM for each day", "Pay Ada 1,000 XLM", "Pay Ada 1,5 XLM", "Pay Ada 0 XLM", "Pay Ada 2 XLM and Chidi 3 XLM", "Pay Ada Eze 2 XLM", "Ada 2 XLM", "Pay Adaeze 2 XLM", "Did you pay Ada 2 XLM", "Pay <0> 2 XLM", "Pay everyone 2 XLM", "Pay Ada 2 XLM for Ben & Sons", "Pay Ada -2 XLM", ""]) {
    assert.equal(read(order), undefined, order);
  }
});

test("a first name that two people share needs the whole name", () => {
  const two = [{ name: "Ada Obi", address: ADA }, { name: "Ada Eze", address: BEN }];
  assert.equal(read("Pay Ada 2 XLM", two), undefined);
  assert.deepEqual(read("Pay Ada Eze 2 XLM", two), [[BEN, 2]]);
  assert.deepEqual(read("Pay Ada 2 XLM", [{ name: "Ada", address: ADA }, { name: "Ada Eze", address: BEN }]), [[ADA, 2]]);
});

test("names in any script, and names that look like code, are taken as they are", () => {
  const list = [{ name: "Ọláyínká", address: ADA }, { name: "A.B. (shop) $1", address: BEN }];
  assert.deepEqual(read("Pay ọláyínká 2 XLM and A.B. (shop) $1 3 XLM", list), [[ADA, 2], [BEN, 3]]);
});

test("the AI never sees an address, saved or not", () => {
  const { text, who } = readOrder(`Pay ${STRANGER} 1 XLM and ${ADA} 2 XLM`, people);
  assert.equal(text, "Pay WALLET_1 1 XLM and Ada Obi 2 XLM");
  assert.equal(who("wallet_1")!.address, STRANGER);
  assert.equal(who("ADA")!.address, ADA);
  assert.equal(who("Chidi"), undefined);
});

test("a browser's list must be in order", () => {
  assert.deepEqual(parseContacts([{ name: "  Ada \n Obi ", address: ADA }]), [people[0]]);
  for (const bad of [undefined, "x", [{ name: "Ada" }], [{ name: "", address: ADA }], [{ name: "12", address: ADA }], [{ name: "Ada", address: "GABC" }], [{ name: "Ada", address: ADA }, { name: "ada", address: BEN }], [{ name: "a".repeat(31), address: ADA }], Array.from({ length: 18 }, (_, i) => ({ name: `a${i}`, address: g() }))]) {
    assert.equal(parseContacts(bad), undefined);
  }
});

// ------------------------------------------------------------------ carrying it out

const calls = (...list: [string, object][]): Turn => ({ text: "", stop: "tool", calls: list.map(([name, input], i) => ({ id: String(i), name, input })) });
const pay = (to: string, amount_xlm: string): [string, object] => ["pay", { to, amount_xlm, reason: "the owner asked" }];
const model = (...turns: (Turn | Error)[]) => {
  const told: string[] = [];
  const client = (system: string, user: string) => {
    told.push(system + user);
    return {
      next: async () => {
        const t = turns.shift() ?? ({ text: "Done.", stop: "end", calls: [] } satisfies Turn);
        if (t instanceof Error) throw t;
        return t;
      },
      answer: () => {},
    };
  };
  return { told, client };
};
const order = async (text: string, ...turns: (Turn | Error)[]) => {
  const { told, client } = model(...turns);
  const outcome = await runOrder(VAULT, () => {}, text, people, client);
  return { told, outcome, result: (outcome.data as { order: OrderResult }).order };
};
const moves = (sent: { args: unknown[] }[]) => sent.map((s) => [s.args[1], Number(s.args[2]) / 1e7]);

test("the AI pays someone who is approved", async () => {
  const sent = fakeLedger();
  const { told, outcome, result } = await order("Pay the demo shop 2 XLM", calls(pay("Demo shop", "2")));
  assert.deepEqual(moves(sent), [[SHOP, 2]]);
  assert.deepEqual(result.paid, [{ name: "Demo shop", xlm: "2" }]);
  assert.equal(outcome.ok, true);
  assert.doesNotMatch(told[0]!, /\b[GC][A-Z2-7]{55}\b/);
});

test("a wallet that isn't approved is refused by the contract, on the ledger", async () => {
  const sent = fakeLedger();
  const { outcome, result } = await order("Pay Ada 1 XLM", calls(pay("Ada Obi", "1")));
  assert.deepEqual(moves(sent), [[ADA, 1]], "the order really went to the vault");
  assert.deepEqual(result.refused, [{ name: "Ada Obi", xlm: "1", why: "not-approved" }]);
  assert.equal(outcome.ok, false);
  assert.equal(Object.keys(outcome.txHashes).length, 1);
});

test("an AI that repeats itself pays once", async () => {
  const sent = fakeLedger();
  await order("Pay the demo shop 1 XLM", calls(pay("Demo shop", "1"), pay("Demo shop", "1")), calls(pay("Demo shop", "1")));
  assert.deepEqual(moves(sent), [[SHOP, 1]]);
});

test("an AI that gets the amount or the person wrong can't pay it: the owner's own words are followed", async () => {
  const sent = fakeLedger();
  const { result } = await order("Pay the demo shop 1 XLM", calls(pay("Demo shop", "4"), pay("Ada", "1")));
  assert.deepEqual(moves(sent), [[SHOP, 1]]);
  assert.deepEqual(result.paid, [{ name: "Demo shop", xlm: "1" }]);
});

test("what plain code can't read is shown to the owner first, in words that it can read", async () => {
  const sent = fakeLedger();
  const { outcome, result } = await order("the shop gets a couple of lumens and ada one", calls(pay("Demo shop", "2"), pay("Ada Obi", "1")));
  assert.deepEqual(sent, []);
  assert.equal(result.suggest, "Pay Demo shop 2 XLM and Ada Obi 1 XLM");
  assert.deepEqual(read(result.suggest!), [[SHOP, 2], [ADA, 1]]);
  assert.equal(outcome.ok, false);
});

test("someone who isn't saved stops the whole order", async () => {
  const sent = fakeLedger();
  const { result } = await order("Pay the demo shop 1 XLM and Chidi 2 XLM", calls(pay("Demo shop", "1"), pay("Chidi", "2")));
  assert.deepEqual(sent, []);
  assert.equal(result.unknown, "Chidi");
  assert.equal(result.suggest, undefined);
});

test("the AI's question reaches the owner, but not in place of a clear order", async () => {
  const sent = fakeLedger();
  assert.equal((await order("Pay Ada", calls(["ask_owner", { question: "How much should Ada get?" }]))).result.ask, "How much should Ada get?");
  assert.deepEqual(sent, []);
  const { result } = await order("Pay the demo shop 1 XLM", calls(["ask_owner", { question: "Are you sure?" }]));
  assert.deepEqual([result.ask, result.paid.length], [undefined, 1]);
});

test("an AI that goes away before it pays leaves the order to the next one, and after that it isn't started again", async () => {
  const sent = fakeLedger();
  await assert.rejects(order("Pay the demo shop 1 XLM", new AiDown("off")), AiDown);
  assert.deepEqual(sent, []);
  const { result } = await order("Pay the demo shop 1 XLM and the demo shop 2 XLM", calls(pay("Demo shop", "1")), new AiDown("off"));
  assert.deepEqual(moves(sent), [[SHOP, 1], [SHOP, 2]]);
  assert.equal(result.paid.length, 2);
});

test("when nobody hears what became of a payment, the owner is told, and nothing more is sent", async () => {
  const sent = fakeLedger({ lost: true });
  const { result } = await order("Pay the demo shop 1 XLM and the demo shop 2 XLM", calls(pay("Demo shop", "1")));
  assert.equal(sent.length, 1);
  assert.deepEqual(result.unsure, [{ name: "Demo shop", xlm: "1" }]);
  assert.deepEqual(result.paid, []);
});

test("an owner's long wait is told at once: nobody else has to sit it out", async () => {
  const sent = fakeLedger({ waitMs: 7_200_000 });
  const { result } = await order("Pay the demo shop 1 XLM", calls(pay("Demo shop", "1")));
  assert.deepEqual(sent, []);
  assert.equal(result.refused[0]!.why, "wait");
  assert.ok(Math.abs(result.refused[0]!.waitMs! - 7_200_000) < 120_000);
});

test("without an AI a plain order still works, and an unclear one is asked about", async () => {
  const sent = fakeLedger();
  const run = async (text: string) => ((await scriptedOrder(VAULT, () => {}, text, people)).data as { order: OrderResult }).order;
  assert.equal((await run("Pay the demo shop 1 XLM")).paid.length, 1);
  assert.equal((await run("Pay Chidi 2 XLM")).unknown, "Chidi");
  assert.match((await run("Pay Ada")).ask!, /who to pay and how much/);
  assert.match((await run(`Pay ${Array(5).fill("the demo shop 1 XLM").join(" and ")}`)).ask!, /up to 4 payments/);
  assert.equal(sent.length, 1);
});
