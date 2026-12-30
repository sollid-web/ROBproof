/**
 * The agent's everyday job: the owner writes "Pay Ada 2 XLM" and the agent pays Ada.
 *
 * Two different checks, for two different risks:
 *   - who may be paid, and how much in all, is the vault's to decide. Nothing here looks at the approved list:
 *     an order for a wallet that isn't on it goes to the contract, and the contract refuses it.
 *   - whether the AI understood the owner is checked here. Plain code reads the order too, and money moves only
 *     where both read the same. For anything else the owner is shown what the AI understood, and says yes or no.
 *
 * Names come from the owner's browser with each order. They are not stored, logged or put on the ledger.
 */
import type { Emit, Outcome } from "./core.js";
import { AgentTools, converse, defaultClient, isAddress, parseAmount, reason, unlessMoved, type How, type ModelClient, type Result } from "./llm.js";
import { tool, type ToolSpec } from "./models.js";
import { errorText, xlm } from "./stellar.js";

export type Contact = { name: string; address: string };
export const MAX_NAME_CHARS = 30;
/** The vault approves at most 16 wallets. The app may add one that it wants to see refused. */
const MAX_CONTACTS = 17;
/** What one run may send (MAX_TXS in llm.ts). */
export const MAX_PAYMENTS = 4;

/** The contacts a browser sent, or undefined if they aren't in order. */
export function parseContacts(raw: unknown): Contact[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_CONTACTS) return undefined;
  const seen = new Set<string>();
  const contacts: Contact[] = [];
  for (const c of raw as { name?: unknown; address?: unknown }[]) {
    if (typeof c?.name !== "string" || typeof c.address !== "string") return undefined;
    const name = tidy(c.name);
    if (!name || name.length > MAX_NAME_CHARS || !/\p{L}/u.test(name) || !isAddress(c.address) || seen.has(fold(name))) return undefined;
    seen.add(fold(name));
    contacts.push({ name, address: c.address });
  }
  return contacts;
}
const tidy = (s: string) => s.normalize("NFC").replace(/[\s\p{Cc}]+/gu, " ").trim();
const fold = (s: string) => s.toLowerCase();

// ------------------------------------------------------------------ reading the order without an AI

/** `say` is what the owner can write to mean this wallet: its name, or its address if it has none. */
type Payee = { say: string; name: string; address: string };
export type Payment = { to: Payee; amount: bigint };
export type Reading = {
  /** The order as the AI gets it: addresses have become WALLET_1 and so on. */
  text: string;
  /** Finds who a word from the AI stands for. */
  who: (word: string) => Payee | undefined;
  /** What the order says, when it can only mean one thing. */
  payments?: Payment[];
};

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const VERB = "(?:pay|send|give|transfer|tip)";
const WHO = "(?:the )?<(\\d+)>";
const AMOUNT = `(\\d{1,9}(?:\\.\\d{1,7})?|${WORDS.slice(1).join("|")}) ?(?:xlm|lumens?)`;
/** What a payment is for may follow it, unless it asks for more than one payment now. */
const WHY = "(?: for (?!.*\\b(?:each|every|daily|weekly|monthly|per)\\b)[^<]+)?";
const SHAPES = [`(${VERB} )?(?:to )?${WHO} ${AMOUNT}${WHY}`, `(${VERB} )?${AMOUNT} to ${WHO}${WHY}`].map((s) => new RegExp(`^${s}$`, "i"));
const POLITE = /^(?:(?:please|kindly|now|hi|hello|hey|agent|can you|could you|i want you to|i want to)[ ,]+)+/i;

export function readOrder(raw: string, contacts: Contact[]): Reading {
  const order = tidy(raw);
  const people: Payee[] = contacts.map((c) => ({ say: c.name, ...c }));
  const known = new Map(contacts.map((c, i) => [fold(c.name), i]));
  // "Ada" is enough for Ada Obi, as long as no one else is called Ada.
  const firsts = contacts.map((c) => fold(c.name.split(" ")[0]!));
  firsts.forEach((first, i) => {
    if (first.length > 1 && !known.has(first) && firsts.indexOf(first) === firsts.lastIndexOf(first)) known.set(first, i);
  });

  const wallets: string[] = [];
  const names = [...known.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const mentions = new RegExp(`(?<![\\p{L}\\p{N}])(?:([GC][A-Z2-7]{55})${names.length ? `|(${names.join("|")})` : ""})(?![\\p{L}\\p{N}])`, "giu");
  const swap = (put: (person: number, wallet?: string) => string) =>
    order.replace(mentions, (hit: string, address?: string) => {
      if (!address) return put(known.get(fold(hit))!);
      if (!isAddress(address)) return hit;
      const saved = people.findIndex((p) => p.address === address);
      if (saved >= 0) return put(saved);
      people.push({ say: address, name: "that wallet", address });
      wallets.push(address);
      return put(people.length - 1, address);
    });
  const marked = swap((n) => `<${n}>`);
  // The second pass finds every address saved, so it names them as the first pass numbered them.
  const wallet = (address: string) => `WALLET_${wallets.indexOf(address) + 1}`;
  const text = order.replace(/\b[GC][A-Z2-7]{55}\b/g, (a) => (wallets.includes(a) ? wallet(a) : (people.find((p) => p.address === a)?.say ?? a)));

  return {
    text,
    who: (word) => {
      const w = tidy(word);
      const saved = known.get(fold(w));
      if (saved !== undefined) return people[saved];
      const at = /^wallet_(\d+)$/i.exec(w)?.[1];
      const address = at ? wallets[Number(at) - 1] : w;
      return people.find((p) => p.address === address);
    },
    payments: order.includes("<") ? undefined : readPayments(marked, people),
  };
}

function readPayments(marked: string, people: Payee[]): Payment[] | undefined {
  const parts = marked
    .replace(POLITE, "")
    .replace(/[\s.!]+$/, "")
    .split(/\s*(?:[;&]|,(?!\d)|\band\b|\bthen\b)\s*/i)
    .filter(Boolean);
  const payments: Payment[] = [];
  for (const part of parts) {
    const payFirst = SHAPES[0]!.exec(part);
    const m = payFirst ?? SHAPES[1]!.exec(part);
    if (!m || (!payments.length && !m[1])) return undefined;
    const [who, much] = payFirst ? [m[2]!, m[3]!] : [m[3]!, m[2]!];
    const word = WORDS.indexOf(much.toLowerCase());
    const amount = word > 0 ? BigInt(word) * 10_000_000n : parseAmount(much);
    if (amount <= 0n) return undefined;
    payments.push({ to: people[Number(who)]!, amount });
  }
  return payments.length ? payments : undefined;
}

// ------------------------------------------------------------------ what came of it

/** Why nothing was paid. The first four are the contract's word, the next two the token's. */
export type Why = "not-approved" | "limit" | "wait" | "off" | "money" | "wallet" | "other";
export type OrderLine = { name: string; xlm: string };
export type OrderResult = {
  paid: OrderLine[];
  refused: (OrderLine & { why: Why; waitMs?: number })[];
  /** Sent, but Stellar hasn't said what became of it. Doing it again could pay twice. */
  unsure: OrderLine[];
  /** What the agent needs to know from the owner. */
  ask?: string;
  /** The order as the AI understood it, for the owner to confirm. It reads the same to everyone. */
  suggest?: string;
  /** Someone in the order who isn't saved. */
  unknown?: string;
};

const WHYS: Record<string, Why> = {
  PayeeNotAllowed: "not-approved",
  ExceedsSpendLimit: "limit",
  CooldownActive: "wait",
  AgentNotAuthorized: "off",
  // The vault uses these two numbers only while it is made and for sums that don't fit. Here they are the XLM
  // token's own: 10 says the vault holds too little, 6 that the other wallet isn't open on Stellar yet.
  InvalidConfig: "money",
  Overflow: "wallet",
};
const plain = (amount: bigint) => xlm(amount).replaceAll(",", "");
const sentence = (payments: Payment[]) => `Pay ${payments.map((p) => `${p.to.say} ${plain(p.amount)} XLM`).join(" and ")}`;
export const HOW_TO_ASK = "Tell me who to pay and how much, like “Pay Ada 2 XLM”.";

class OrderRun {
  readonly result: OrderResult = { paid: [], refused: [], unsure: [] };
  private readonly left: Payment[];
  private readonly understood: Payment[] = [];

  constructor(
    private readonly reading: Reading,
    readonly tools: AgentTools,
  ) {
    this.left = [...(reading.payments ?? [])];
  }

  /** Something was sent or refused, so another AI must not start over. */
  get moved() {
    return this.result.paid.length + this.result.refused.length + this.result.unsure.length > 0;
  }

  async run(name: string, input: unknown): Promise<Result> {
    const a = (input ?? {}) as Record<string, unknown>;
    if (name === "ask_owner") {
      this.result.ask ??= tidy(String(a.question ?? "")).slice(0, 200) || HOW_TO_ASK;
      return { content: "The owner will see your question. Stop here." };
    }
    if (name !== "pay") return { content: `There is no tool called ${name}`, isError: true };

    const word = tidy(String(a.to ?? ""));
    const to = this.reading.who(word);
    if (!to) {
      // Only a name that the owner wrote is worth asking them about.
      if (word && fold(this.reading.text).includes(fold(word))) this.result.unknown ??= word.slice(0, MAX_NAME_CHARS);
      return { content: `${word} isn't on the owner's list, so there is no wallet to pay. Stop here.`, isError: true };
    }
    let amount: bigint;
    try {
      amount = parseAmount(String(a.amount_xlm ?? "").replace(/[\s,]|XLM/gi, ""));
    } catch (e) {
      return { content: errorText(e), isError: true };
    }
    const at = this.left.findIndex((p) => p.to === to && p.amount === amount);
    if (at < 0) {
      if (!this.reading.payments && amount > 0n && this.understood.length < MAX_PAYMENTS) this.understood.push({ to, amount });
      return { content: this.reading.payments ? "The owner's order has no such payment left. Stop here." : "Nothing was sent. The owner will be asked if this is what they meant. Stop here." };
    }
    return this.pay(this.left.splice(at, 1)[0]!, typeof a.reason === "string" ? a.reason : undefined);
  }

  private async pay({ to, amount }: Payment, why?: string): Promise<Result> {
    const line = { name: to.name, xlm: plain(amount) };
    const { tools, result } = this;
    const [paid, refusals] = [tools.paid, tools.rejections.length];
    tools.sent = false;
    const answer = await tools.run("pay", { to: to.address, amount_xlm: line.xlm, reason: why ?? "" });
    const refusal = tools.rejections[refusals];
    if (tools.paid > paid) result.paid.push(line);
    else if (refusal) result.refused.push({ ...line, why: WHYS[refusal.split(" ")[0]!] ?? "other" });
    else if (tools.sent) result.unsure.push(line);
    else {
      const minutes = /pay again in (\d+) minutes/.exec(answer.content)?.[1];
      result.refused.push({ ...line, ...(minutes ? { why: "wait" as const, waitMs: Number(minutes) * 60_000 } : { why: /not authorized/.test(answer.content) ? ("off" as const) : ("other" as const) }) });
    }
    return answer;
  }

  /** What the owner clearly ordered and nobody did yet. */
  async finish() {
    // After an answer that never came, stop: the next payment could meet the same trouble.
    while (this.left.length && !this.result.unsure.length) await this.pay(this.left.shift()!);
  }

  outcome(): Outcome {
    const r = this.result;
    // One answer: what was done, or the one thing the owner has to settle first.
    if (this.moved) r.ask = r.unknown = undefined;
    else if (r.unknown) r.ask = undefined;
    else if (this.understood.length) [r.suggest, r.ask] = [sentence(this.understood), undefined];
    else r.ask ??= HOW_TO_ASK;
    const list = (lines: OrderLine[]) => lines.map((l) => `${l.name} ${l.xlm} XLM`).join(" and ");
    const summary = [
      r.paid.length && `Paid ${list(r.paid)}`,
      r.refused.length && `Refused: ${list(r.refused)}`,
      r.unsure.length && `Not confirmed yet: ${list(r.unsure)}`,
      r.unknown && `${r.unknown} isn’t on the list`,
      r.suggest && `Not sent. Did you mean: ${r.suggest}?`,
      r.ask,
    ].filter(Boolean);
    return { ok: r.paid.length > 0 && !r.refused.length && !r.unsure.length, summary: summary.join(". "), txHashes: this.tools.tx, data: { order: r } };
  }
}

// ------------------------------------------------------------------ the AI's side

export const ORDER_TOOLS: ToolSpec[] = [
  tool("pay", "Send XLM from the owner's vault to one person or shop", {
    to: { type: "string", description: "A name from the owner's list, or a WALLET_n that the owner wrote" },
    amount_xlm: { type: "string", description: 'XLM to send, as a decimal such as "2" or "0.5"' },
    reason,
  }),
  tool("ask_owner", "Ask the owner one short question when the order is unclear. Nothing is sent", { question: { type: "string", description: "One short, everyday question" } }),
];

function orderPrompt({ text }: Reading, contacts: Contact[]) {
  const system = `You make payments for the owner of a vault. Carry out the owner's order with the pay tool: one call for each payment, in XLM.

Never guess a person or an amount. If someone in the order isn't on the owner's list, still call pay with the name as the owner wrote it. Use ask_owner if no amount is given, if it is in another currency, if the payment is for later or should repeat, or if the message isn't an order to pay. The vault itself checks every payment, so don't hold one back because a wallet might not be approved.`;
  const list = contacts.length ? contacts.map((c) => `- ${c.name}`).join("\n") : "(empty)";
  return { system, user: `The owner's list:\n${list}\n\nThe owner's order:\n${text}` };
}

const start = (vault: string, emit: Emit, order: string, contacts: Contact[]) => {
  const reading = readOrder(order, contacts);
  return { reading, run: new OrderRun(reading, new AgentTools(vault, emit, "strangers")) };
};
const tooMany = ({ payments }: Reading) => !!payments && payments.length > MAX_PAYMENTS;
const splitIt = (run: OrderRun) => {
  run.result.ask = `One order can hold up to ${MAX_PAYMENTS} payments. Please send the rest in another one.`;
  return run.outcome();
};

/** An AI carries out the owner's order. Throws AiDown only if nothing was sent or refused yet. */
export async function runOrder(vault: string, emit: Emit, order: string, contacts: Contact[], client: ModelClient = defaultClient(), how: How = {}): Promise<Outcome> {
  const { reading, run } = start(vault, emit, order, contacts);
  if (tooMany(reading)) return splitIt(run);
  const { system, user } = orderPrompt(reading, contacts);
  await converse(client(system, user, ORDER_TOOLS), run, emit, how).catch(unlessMoved(() => run.moved));
  await run.finish();
  return run.outcome();
}

/** The same without an AI: it does what the order clearly says, and asks about the rest. */
export async function scriptedOrder(vault: string, emit: Emit, order: string, contacts: Contact[]): Promise<Outcome> {
  const { reading, run } = start(vault, emit, order, contacts);
  if (tooMany(reading)) return splitIt(run);
  if (!reading.payments) {
    const stranger = new RegExp(`^${VERB} (?:to )?(?!the\\b|<)(\\p{L}[\\p{L}\\p{N}'’.-]*(?: \\p{L}[\\p{L}\\p{N}'’.-]*)?) \\d`, "iu").exec(tidy(order).replace(POLITE, ""))?.[1];
    if (stranger && !reading.who(stranger)) run.result.unknown = stranger.slice(0, MAX_NAME_CHARS);
  }
  await run.finish();
  return run.outcome();
}
