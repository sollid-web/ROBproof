/**
 * Finds a passkey owner's account and vaults from the ledger alone, so signing in
 * works on a device that has never seen them. Nothing is stored: a restart loses nothing.
 *
 * The account lookup speaks smart-account-kit's indexer format. The kit treats the answer
 * as a hint and checks it itself: the creation transaction, the account code, the passkey's
 * public key and a fresh signature. A wrong answer here cannot open anyone's account.
 */
import { Address, Contract, FeeBumpTransaction, hash, Keypair, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { AGENT } from "../../agent/src/core.js";
import { NETWORK_PASSPHRASE, read, rpcServer } from "../../agent/src/stellar.js";
import { relayerKp, SMART_ACCOUNT_WASM_HASH } from "./config.js";

const HORIZON_URL = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
/** smart-account-kit derives every account address from this fixed, public deployer. */
const KIT_DEPLOYER = Keypair.fromRawEd25519Seed(hash(Buffer.from("openzeppelin-smart-account-kit"))).publicKey();
const MAX_VAULTS = 20;

function contractIdFrom(preimage: xdr.ContractIdPreimage): string {
  const full = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({ networkId: hash(Buffer.from(NETWORK_PASSPHRASE)), contractIdPreimage: preimage }),
  );
  return StrKey.encodeContract(hash(full.toXDR()));
}

export function deployedAddress(deployer: string, salt: Uint8Array): string {
  return contractIdFrom(
    xdr.ContractIdPreimage.contractIdPreimageFromAddress(
      new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt: Buffer.from(salt) }),
    ),
  );
}

/** Runs a ledger read again when the connection drops: one lost packet should not stop a sign-in. */
async function reading<T>(read: () => Promise<T>, tries = 3): Promise<T> {
  for (let left = tries - 1; ; left--) {
    try {
      return await read();
    } catch (e) {
      if (left <= 0) throw e;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

/** Ledger in which each existing contract's instance was written; contracts that don't exist are left out. */
async function instances(ids: string[]): Promise<Map<string, number>> {
  const { entries } = await reading(() => rpcServer.getLedgerEntries(...ids.map((id) => new Contract(id).getFootprint())));
  const found = new Map<string, number>();
  for (const e of entries) {
    if (e.key.type === "contractData") found.set(Address.fromScAddress(e.key.contractData.contract).toString(), e.lastModifiedLedgerSeq ?? 0);
  }
  return found;
}

// ---------------------------------------------------------------- account
/** The successful transaction in `ledger` in which our relayer created `account`. */
async function creationTx(account: string, ledger: number): Promise<string | null> {
  const cursor = (BigInt(ledger) << 32n).toString();
  const url = `${HORIZON_URL}/accounts/${relayerKp.publicKey()}/transactions?order=asc&limit=20&cursor=${cursor}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
  const body = (await res.json()) as { _embedded: { records: { hash: string; ledger: number; successful: boolean; envelope_xdr: string }[] } };
  for (const t of body._embedded.records) {
    if (t.ledger !== ledger || !t.successful) continue;
    const tx = TransactionBuilder.fromXDR(t.envelope_xdr, NETWORK_PASSPHRASE);
    const ops = (tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx).operations;
    for (const op of ops) {
      if (op.type !== "invokeHostFunction" || op.func.type !== "hostFunctionTypeCreateContractV2") continue;
      if (contractIdFrom(op.func.createContractV2.contractIdPreimage) === account) return t.hash;
    }
  }
  return null;
}

/** The kit's "schema 2" answer for one passkey, or null when it has no account here. */
export async function lookupAccount(credentialIdHex: string) {
  const account = deployedAddress(KIT_DEPLOYER, hash(Buffer.from(credentialIdHex, "hex")));
  const ledger = (await instances([account])).get(account);
  const tx = ledger ? await reading(() => creationTx(account, ledger)) : null;
  if (!ledger || !tx) return null;
  // Read last: the kit wants an answer at least as recent as its question.
  const { sequence } = await reading(() => rpcServer.getLatestLedger());
  return {
    schema: 2,
    complete: true,
    credentialId: credentialIdHex,
    count: 1,
    indexed_through_ledger: sequence,
    contracts: [
      {
        contract_id: account,
        context_rule_count: 1,
        external_signer_count: 1,
        delegated_signer_count: 0,
        native_signer_count: 0,
        first_seen_ledger: ledger,
        last_seen_ledger: ledger,
        context_rule_ids: [0],
        birth_wasm_hash: SMART_ACCOUNT_WASM_HASH,
        current_wasm_hash: SMART_ACCOUNT_WASM_HASH,
        creation_transaction_hash: tx,
        creation_ledger: ledger,
        derived_address: true,
        collision: false,
        incomplete: false,
      },
    ],
  };
}

// ---------------------------------------------------------------- vaults
/** An allowance vault (PolicyGuard) or a locked one (SignedVault). Each kind has its own addresses. */
export type VaultKind = "vault" | "signed-vault";
/**
 * Only our relayer can deploy to these addresses, so nobody can put a look-alike there.
 * "orbitguard" is the product's first name. Never change it: every vault already made would stop being found.
 */
const vaultSalt = (owner: string, n: number, kind: VaultKind) => hash(Buffer.from(`orbitguard-${kind}:${owner}:${n}`));
const vaultSlots = (owner: string, kind: VaultKind) =>
  Array.from({ length: MAX_VAULTS }, (_, n) => deployedAddress(relayerKp.publicKey(), vaultSalt(owner, n, kind)));

/** Salt for the owner's next vault of this kind. */
export async function nextVaultSalt(owner: string, kind: VaultKind = "vault"): Promise<Uint8Array> {
  const slots = vaultSlots(owner, kind);
  const taken = await instances(slots);
  const n = slots.findIndex((id) => !taken.has(id));
  if (n < 0) throw new Error(`One owner can have at most ${MAX_VAULTS} vaults`);
  return vaultSalt(owner, n, kind);
}

/** Vaults of this kind created for this owner that they still own, newest first. */
export async function vaultsOf(owner: string, kind: VaultKind = "vault"): Promise<string[]> {
  const slots = vaultSlots(owner, kind);
  const live = await instances(slots);
  const mine = await Promise.all(
    slots.filter((id) => live.has(id)).map(async (id) => ((await reading(() => read(id, "owner", [], AGENT))) === owner ? id : null)),
  );
  return mine.filter((id) => id !== null).reverse();
}
