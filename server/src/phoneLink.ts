/**
 * "Sign in with phone": joins one computer to one phone that already holds the owner's passkey.
 *
 * The computer shows a link as a QR code. The phone opens it, the owner compares a number and approves with their passkey,
 * and the computer learns which account it is. The passkey never leaves the phone: when the computer wants something signed
 * it can only ask, and the phone works out by itself what that is, shows it, and signs or refuses.
 *
 * This server carries messages. It checks one thing: that the phone proved the account (ownerProof.ts) it says it has.
 * Links live in memory, so a restart ends them.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { signedInAs } from "./ownerProof.js";

const WAIT_MS = 5 * 60_000;
const IDLE_MS = 30 * 60_000;
const LIFE_MS = 8 * 3_600_000;
/** A phone that took a request and went quiet. The computer stops waiting after the same time. */
const SIGNING_MS = 2 * 60_000;
const MAX_LINKS = 2_000;
const MAX_ACTION = 8_000;

export class LinkError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
const ended = () => new LinkError(404, "The link between your computer and your phone has ended. Please sign in again.");

export type Pass = { token: string; until: number };
export type Answer = { ok: true; hash?: string; pass?: Pass } | { ok: false; cancelled: boolean; error?: string };
type Ask = { n: number; action: string; state: "asked" | "signing" | "answered"; claimed?: number; answer?: Answer };
type Link = {
  code: string;
  computer: Buffer;
  phone?: Buffer;
  address?: string;
  pass?: Pass;
  refused?: boolean;
  ask?: Ask;
  asked: number;
  born: number;
  seen: number;
  phoneSeen: number;
};

const links = new Map<string, Link>();
const secret = () => randomBytes(32).toString("base64url");
const digest = (key: string) => createHash("sha256").update(key).digest();
const alive = (l: Link, now: number) => (l.address ? now - l.seen < IDLE_MS && now - l.born < LIFE_MS : now - l.born < WAIT_MS);

function find(id: string): Link {
  const link = links.get(id);
  if (link && alive(link, Date.now())) return link;
  links.delete(id);
  throw ended();
}
/** Which end is calling, from its `Authorization: Bearer …` key. */
function caller(id: string, header: string | undefined): { link: Link; who: "computer" | "phone" } {
  const link = find(id);
  const key = digest(/^Bearer (\S+)$/.exec(header ?? "")?.[1] ?? "");
  const who = timingSafeEqual(key, link.computer) ? "computer" : link.phone && timingSafeEqual(key, link.phone) ? "phone" : undefined;
  if (!who) throw ended();
  link.seen = Date.now();
  if (who === "phone") link.phoneSeen = link.seen;
  return { link, who };
}
function only(end: "computer" | "phone", id: string, header: string | undefined): Link {
  const { link, who } = caller(id, header);
  if (who !== end) throw new LinkError(403, `Only the ${end} can do that`);
  return link;
}
function checkedPass(body: unknown, address?: string): { address: string; pass: Pass } {
  const { token, until } = (body ?? {}) as Partial<Pass>;
  const account = signedInAs(`Bearer ${String(token)}`);
  if (!account || (address && account !== address)) throw new LinkError(403, "We couldn’t confirm your account. Please try again.");
  return { address: account, pass: { token: String(token), until: Math.min(Number(until) || 0, Date.now() + 3_600_000) } };
}

// ---------------------------------------------------------------- signing in
/** The computer starts here. `id` goes into the QR code; `key` stays on the computer. */
export function startLink() {
  const now = Date.now();
  for (const [id, l] of links) if (!alive(l, now)) links.delete(id);
  if (links.size >= MAX_LINKS) throw new LinkError(503, "Too many people are signing in. Please try again in a few minutes.");
  const id = secret(), key = secret(), code = String(randomInt(1000, 10_000));
  links.set(id, { code, computer: digest(key), asked: 0, born: now, seen: now, phoneSeen: 0 });
  return { id, key, code, expires_in: WAIT_MS / 1000 };
}
/** What the phone shows before anyone approves. A link that was already used shows nothing. */
export function linkCode(id: string) {
  const link = find(id);
  if (link.address || link.refused) throw new LinkError(410, "This code was already used. Get a new one on your computer.");
  return { code: link.code };
}
/** The first phone to prove an account gets the link, and no other can after it. */
export function approveLink(id: string, body: unknown) {
  linkCode(id);
  const link = find(id);
  Object.assign(link, checkedPass(body));
  const key = secret();
  link.phone = digest(key);
  link.seen = link.phoneSeen = Date.now();
  return { key };
}
export function refuseLink(id: string) {
  linkCode(id);
  find(id).refused = true;
  return {};
}

// ---------------------------------------------------------------- afterwards
/** Both ends ask this again and again. Each sees only its own side. */
export function readLink(id: string, header: string | undefined) {
  const { link, who } = caller(id, header);
  if (who === "phone") return { ask: link.ask?.state === "asked" ? { n: link.ask.n, action: link.ask.action } : null };
  if (link.refused) return { status: "refused" };
  if (!link.address) return { status: "waiting" };
  const { ask } = link;
  return {
    status: "linked",
    address: link.address,
    pass: link.pass,
    phoneAwake: Date.now() - link.phoneSeen < 10_000,
    ask: ask ? { n: ask.n, state: ask.state, answer: ask.answer } : null,
  };
}
/** One request at a time. A new one replaces one that nobody has started to sign. */
export function askPhone(id: string, header: string | undefined, body: unknown) {
  const link = only("computer", id, header);
  if (!link.address) throw ended();
  const action = (body as { action?: unknown } | undefined)?.action;
  if (typeof action !== "string" || action.length > MAX_ACTION) throw new LinkError(400, "Missing or oversized action");
  if (link.ask?.state === "signing" && Date.now() - link.ask.claimed! < SIGNING_MS) throw new LinkError(409, "Your phone is still busy with the last request. Finish it there first.");
  link.ask = { n: ++link.asked, action, state: "asked" };
  return { n: link.ask.n };
}
/** The computer takes a request back. Too late once the phone has started to sign. */
export function dropAsk(id: string, header: string | undefined, n: number) {
  const link = only("computer", id, header);
  if (link.ask?.n === n && link.ask.state === "asked") link.ask = undefined;
  return { dropped: link.ask?.n !== n };
}
/** The phone takes a request before it signs, so one that was taken back or replaced is never signed. */
export function claimAsk(id: string, header: string | undefined, n: number) {
  const link = only("phone", id, header);
  if (link.ask?.n !== n || link.ask.state !== "asked") throw new LinkError(409, "Your computer took that request back. Nothing was signed.");
  link.ask.state = "signing";
  link.ask.claimed = Date.now();
  return {};
}
export function answerAsk(id: string, header: string | undefined, n: number, body: unknown) {
  const link = only("phone", id, header);
  if (link.ask?.n !== n || link.ask.state === "answered") throw new LinkError(409, "That request is already answered");
  const { ok, hash, pass, cancelled, error } = (body ?? {}) as { ok?: unknown; hash?: unknown; pass?: unknown; cancelled?: unknown; error?: unknown };
  link.ask.answer = ok === true
    ? { ok, ...(typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? { hash } : {}), ...(pass ? { pass: checkedPass(pass, link.address).pass } : {}) }
    : { ok: false, cancelled: cancelled === true, error: typeof error === "string" ? error.slice(0, 2_000) : undefined };
  link.ask.state = "answered";
  return {};
}
export function endLink(id: string, header: string | undefined) {
  caller(id, header);
  links.delete(id);
  return {};
}
