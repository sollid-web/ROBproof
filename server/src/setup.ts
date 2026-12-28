/**
 * Gets a fresh copy ready, so `npm run launch` works the first time. It fills in only what is missing:
 *
 *   1. free Testnet keys for the owner, the agent and the fee payer
 *   2. free test XLM for them, from Stellar's own faucet
 *   3. an allowance vault and a locked vault owned by this copy, because ours obey only our keys
 *
 * What it makes is written to `.env`, so the next start changes nothing. Keys are never printed.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import type { Emit } from "../../agent/src/core.js";
import { fillEnv } from "./envFile.js";

const ENV_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../.env");
const say = (message: string) => console.log(`· ${message}`);

function save(values: Record<string, string>) {
  writeFileSync(ENV_PATH, fillEnv(readFileSync(ENV_PATH, "utf8"), values));
  Object.assign(process.env, values);
}

// ---------------------------------------------------------------- 1. keys
const blank = ["DEPLOYER_SECRET", "AGENT_SECRET", "RELAYER_SECRET"].filter((name) => !process.env[name]);
if (blank.length) {
  save(Object.fromEntries(blank.map((name) => [name, Keypair.random().secret()])));
  chmodSync(ENV_PATH, 0o600);
  say(`Made ${blank.length} free Testnet key${blank.length > 1 ? "s" : ""} and saved ${blank.length > 1 ? "them" : "it"} in .env`);
}

async function prepare() {
  // The rest reads its settings from the environment once, so it is loaded only now.
  const { AGENT, getPolicy } = await import("../../agent/src/core.js");
  const { DEMO_VAULT, errorText, read, rpcServer } = await import("../../agent/src/stellar.js");
  const { ownerKp, relayerKp, SIGNED_DEMO_VAULT, SIGNED_VAULT_WASM_HASH } = await import("./config.js");
  const { deployVault, resetDemoSession } = await import("./control.js");
  const { deploySignedVault, topUp } = await import("./signed.js");

  const OWNER = ownerKp.publicKey();
  const emit: Emit = (step) => {
    if (step.status === "fail") say(`${step.label}: ${step.detail ?? "failed"}`);
  };

  // ---------------------------------------------------------------- 2. test money
  async function fund(name: string, address: string) {
    if (await rpcServer.getAccount(address).catch(() => undefined)) return;
    await rpcServer.fundAddress(address);
    say(`Free test XLM for the ${name}`);
  }
  await Promise.all([fund("owner", OWNER), fund("agent", AGENT), fund("fee payer", relayerKp.publicKey())]);

  // ---------------------------------------------------------------- 3. vaults this copy owns
  async function isOurs(vault: string | undefined) {
    if (!vault) return false;
    try {
      return (await read(vault, "owner", [], AGENT)) === OWNER;
    } catch (e) {
      // Gone, for example after Testnet starts over. Any other failure stops here, so a slow network never replaces a vault.
      if (/MissingValue|not found/i.test(errorText(e))) return false;
      throw e;
    }
  }

  let vault = DEMO_VAULT;
  if (!(await isOurs(vault))) {
    say("Making your own allowance vault on Stellar Testnet…");
    vault = (await deployVault(OWNER)).contractId!;
    save({ POLICY_GUARD_CONTRACT_ID: vault });
  }
  if (!(await getPolicy(vault))) {
    const { ok } = await resetDemoSession(emit, vault);
    if (!ok) throw new Error("the allowance vault could not be filled");
    say("Allowance vault ready: 25 test XLM, a limit of 5, one approved shop");
  }

  if (SIGNED_VAULT_WASM_HASH) {
    let locked = SIGNED_DEMO_VAULT;
    if (!(await isOurs(locked))) {
      say("Making your own locked vault…");
      locked = (await deploySignedVault(OWNER)).contractId!;
      save({ SIGNED_VAULT_CONTRACT_ID: locked });
      await topUp(emit, locked);
      say("Locked vault ready: 25 test XLM, and nothing leaves without the owner's signature");
    }
  }
}

prepare().then(
  () => process.exit(0),
  (e: unknown) => {
    // Only the first line: the SDK adds every answer it got while waiting.
    say(`Couldn't finish: ${((e as { message?: string }).message ?? String(e)).split("\n")[0].slice(0, 200)}`);
    process.exit(1);
  },
);
