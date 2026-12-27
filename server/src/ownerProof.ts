/**
 * Proof that a caller holds an account, asked for before the server runs its agent on that account's vault.
 *
 *   wallets (G…)   SEP-10: the wallet signs a challenge transaction that can never be submitted.
 *   passkeys (C…)  SEP-45: the smart account approves one call to Stellar's web-auth contract, which is only simulated.
 *
 * Neither moves money or costs a fee. A challenge works once, within five minutes, and buys a session of an hour.
 * Both live in memory, so a restart ends them and the owner approves again.
 */
import { createHash, randomBytes } from "node:crypto";
import { Account, authorizeEntry, BASE_FEE, inspectAuthEntry, nativeToScVal, Operation, rpc, StrKey, TransactionBuilder, WebAuth, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, rpcServer } from "../../agent/src/stellar.js";
import { AUTH_DOMAIN, ownerKp, relayerKp, WEB_AUTH_CONTRACT, WEB_AUTH_WASM_HASH } from "./config.js";

const CHALLENGE_S = 300;
const SESSION_S = 3_600;
/** Ledgers close about every 5 seconds: a little longer than a challenge lives. */
const CHALLENGE_LEDGERS = 72;
const SERVER = relayerKp.publicKey();

export class NotProven extends Error {}

/** The two shapes of SEP-10 and SEP-45. */
export type Challenge = { transaction: string } | { authorization_entries: string[] };

// ---------------------------------------------------------------- what the server remembers
class Shortlived<T> {
  readonly #items = new Map<string, { value: T; expires: number }>();
  constructor(readonly seconds: number) {}
  add(key: string, value: T) {
    const now = Date.now();
    for (const [k, v] of this.#items) if (v.expires <= now) this.#items.delete(k);
    this.#items.set(key, { value, expires: now + this.seconds * 1000 });
  }
  get(key: string): T | undefined {
    const found = this.#items.get(key);
    return found && found.expires > Date.now() ? found.value : undefined;
  }
  /** Removed before anything else is checked, so one challenge can't be used twice at the same moment. */
  take(key: string): T {
    const value = this.get(key);
    this.#items.delete(key);
    if (value === undefined) throw new NotProven("That approval was already used or took too long. Please try again.");
    return value;
  }
}
const walletChallenges = new Shortlived<string>(CHALLENGE_S);
const passkeyChallenges = new Shortlived<{ account: string; nonce: string }>(CHALLENGE_S);
const sessions = new Shortlived<string>(SESSION_S);

/** The address a session belongs to, from an `Authorization: Bearer …` header. */
export function signedInAs(header: string | undefined): string | undefined {
  const token = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  return token && sessions.get(token);
}

// ---------------------------------------------------------------- the two steps
export async function challenge(account: string): Promise<Challenge> {
  return StrKey.isValidContract(account) ? challengePasskey(account) : challengeWallet(account);
}

export async function prove(body: unknown): Promise<{ token: string; expires_in: number }> {
  const { transaction, authorization_entries: entries } = (body ?? {}) as { transaction?: unknown; authorization_entries?: unknown };
  let account: string;
  if (typeof transaction === "string") account = await proveWallet(transaction);
  else if (Array.isArray(entries)) account = await provePasskey(entries.map(String));
  else throw new NotProven("Send a signed transaction or authorization entries");
  const token = randomBytes(32).toString("base64url");
  sessions.add(token, account);
  return { token, expires_in: SESSION_S };
}

// ---------------------------------------------------------------- wallets, SEP-10
const idOf = (tx: { hash(): Uint8Array }) => Buffer.from(tx.hash()).toString("hex");

function challengeWallet(account: string): Challenge {
  const transaction = WebAuth.buildChallengeTx(relayerKp, account, AUTH_DOMAIN, CHALLENGE_S, NETWORK_PASSPHRASE, AUTH_DOMAIN);
  walletChallenges.add(idOf(TransactionBuilder.fromXDR(transaction, NETWORK_PASSPHRASE)), account);
  return { transaction };
}

async function proveWallet(signed: string): Promise<string> {
  try {
    const { tx } = WebAuth.readChallengeTx(signed, SERVER, NETWORK_PASSPHRASE, AUTH_DOMAIN, AUTH_DOMAIN);
    const account = walletChallenges.take(idOf(tx));
    // The keys that may sign for this account today, and the weight an owner's call on the vault needs too.
    const entry = await rpcServer.getAccountEntry(account);
    const [master = 0, , medium = 0] = entry.thresholds.toBytes();
    const signers = [{ key: account, weight: master, type: "ed25519_public_key" }];
    for (const { key, weight } of entry.signers) {
      if (key.type === "signerKeyTypeEd25519") signers.push({ key: StrKey.encodeEd25519PublicKey(key.ed25519.toBytes()), weight, type: "ed25519_public_key" });
    }
    WebAuth.verifyChallengeTxThreshold(signed, SERVER, NETWORK_PASSPHRASE, Math.max(1, medium), signers, AUTH_DOMAIN, AUTH_DOMAIN);
    return account;
  } catch (e) {
    if (e instanceof NotProven) throw e;
    throw new NotProven("We couldn’t confirm that wallet’s signature. Please try again.", { cause: e });
  }
}

// ---------------------------------------------------------------- passkeys, SEP-45
/** One simulated call to the web-auth contract, which asks both the server and the account to approve it. */
async function webAuthVerify(account: string, nonce: string, auth?: xdr.SorobanAuthorizationEntry[]) {
  const wasm = await rpcServer.getContractWasmByContractId(WEB_AUTH_CONTRACT);
  if (createHash("sha256").update(wasm).digest("hex") !== WEB_AUTH_WASM_HASH) throw new Error("Stellar's web-auth contract has new code; check it before trusting it");
  const args = { account, home_domain: AUTH_DOMAIN, nonce, web_auth_domain: AUTH_DOMAIN, web_auth_domain_account: SERVER };
  const tx = new TransactionBuilder(new Account(ownerKp.publicKey(), "0"), { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(
      Operation.invokeContractFunction({
        contract: WEB_AUTH_CONTRACT,
        function: "web_auth_verify",
        args: [nativeToScVal(args, { type: Object.fromEntries(Object.keys(args).map((k) => [k, ["symbol", "string"]])) })],
        auth,
      }),
    )
    .setTimeout(CHALLENGE_S)
    .build();
  return rpcServer.simulateTransaction(tx, undefined, auth ? "enforce" : "record");
}

/** Both entries approve the same call, and its nonce makes that call unique. */
const callOf = (e: xdr.SorobanAuthorizationEntry) => e.rootInvocation.toXDR("base64");

async function challengePasskey(account: string): Promise<Challenge> {
  const nonce = randomBytes(24).toString("base64url");
  const sim = await webAuthVerify(account, nonce);
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error("Stellar's web-auth contract did not answer");
  const entries = await Promise.all(
    sim.result.auth.map((e) => (inspectAuthEntry(e).address === SERVER ? authorizeEntry(e, relayerKp, sim.latestLedger + CHALLENGE_LEDGERS, NETWORK_PASSPHRASE) : e)),
  );
  const asked = entries.find((e) => inspectAuthEntry(e).address === account);
  if (!asked) throw new Error("Stellar's web-auth contract did not ask for this account");
  passkeyChallenges.add(callOf(asked), { account, nonce });
  return { authorization_entries: entries.map((e) => e.toXDR("base64")) };
}

async function provePasskey(signed: string[]): Promise<string> {
  let entries: xdr.SorobanAuthorizationEntry[];
  try {
    if (signed.length !== 2) throw new Error("expected the server's entry and the account's");
    entries = signed.map((s) => xdr.SorobanAuthorizationEntry.fromXDR(s, "base64"));
  } catch (e) {
    throw new NotProven("That isn’t an approval we asked for.", { cause: e });
  }
  const { account, nonce } = passkeyChallenges.take(callOf(entries[0]!));
  // The network itself checks the passkey: the contract asks this account, and its own code verifies the signature.
  const sim = await webAuthVerify(account, nonce, entries);
  if (rpc.Api.isSimulationError(sim)) throw new NotProven("We couldn’t confirm that passkey’s approval. Please try again.", { cause: sim.error });
  return account;
}

/** Same check as `StrKey` for the two kinds of owner. */
export const isAccount = (id: string) => StrKey.isValidEd25519PublicKey(id) || StrKey.isValidContract(id);
