import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { env } from "../../agent/src/stellar.js";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
/** Spent payments. Tests point this elsewhere so they never touch real history. */
export const DATA_DIR = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(here, "../.data");

/** Hosting platforms assign PORT; SERVER_PORT is the local setting. */
export const PORT = Number(process.env.PORT ?? process.env.SERVER_PORT ?? 4021);
export const MERCHANT = env("MERCHANT_PUBLIC");
export const PRICE = BigInt(env("PRICE_STROOPS"));
export const MAX_PAYMENT_AGE_S = Number(process.env.MAX_PAYMENT_AGE_S ?? 300);

/** The current build first, then the earlier ones. People keep the vaults they made, so a new build must not shut them out. */
const builds = (current: string, earlier = "") => [...new Set([current, ...earlier.split(",").map((s) => s.trim())])].filter(Boolean);

/** Current PolicyGuard build (v4); new vaults are deployed from it. */
export const POLICY_GUARD_WASM_HASH = env("POLICY_GUARD_WASM_HASH");
/** Every PolicyGuard build this server works with (v1 to v4). */
export const POLICY_GUARD_BUILDS = builds(POLICY_GUARD_WASM_HASH, process.env.POLICY_GUARD_ACCEPTED_WASM_HASHES);

/** SignedVault build and demo vault. Without them the app has no signed-payments page. */
export const SIGNED_VAULT_WASM_HASH = process.env.SIGNED_VAULT_WASM_HASH || undefined;
export const SIGNED_DEMO_VAULT = (SIGNED_VAULT_WASM_HASH && process.env.SIGNED_VAULT_CONTRACT_ID) || undefined;
/** Every SignedVault build this server works with (v4 and v5). Empty while the page is off. */
export const SIGNED_VAULT_BUILDS = SIGNED_VAULT_WASM_HASH ? builds(SIGNED_VAULT_WASM_HASH, process.env.SIGNED_VAULT_ACCEPTED_WASM_HASHES) : [];
/** Builds whose `agent_payment` events the paywall accepts. */
export const ACCEPTED_WASM_HASHES = [...POLICY_GUARD_BUILDS, ...SIGNED_VAULT_BUILDS];

/** Smart-account build the relayer will sponsor deployments for. */
export const SMART_ACCOUNT_WASM_HASH = env("SMART_ACCOUNT_WASM_HASH");
export const WEBAUTHN_VERIFIER_ID = env("WEBAUTHN_VERIFIER_ID");

export const ownerKp = Keypair.fromSecret(env("DEPLOYER_SECRET"));
export const relayerKp = Keypair.fromSecret(env("RELAYER_SECRET"));

// --- owners proving a vault is theirs
/** The address people see in their browser. A proof made for another site is refused. */
export const AUTH_DOMAIN = process.env.AUTH_DOMAIN ?? process.env.RAILWAY_PUBLIC_DOMAIN ?? `localhost:${PORT}`;
/** Stellar's web-auth contract on Testnet (SEP-45), and the only build of it that is trusted: its admin could replace the code. */
export const WEB_AUTH_CONTRACT = process.env.WEB_AUTH_CONTRACT_ID ?? "CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX";
export const WEB_AUTH_WASM_HASH = process.env.WEB_AUTH_WASM_HASH ?? "edda1959f82a268a518d7a274da6499dc75efadd4033de308b80a5a4c8aa0323";

export const DEFAULT_POLICY = { maxSpend: 5n * 10_000_000n, cooldownMs: 10_000n };

// --- public demo limits
/** Runs on the main AI per UTC day: for everyone together, so the bill has a limit, and for one visitor, so nobody uses them all up. After that the tester AIs answer, then a script. */
export const LLM_DAILY_RUNS = Number(process.env.LLM_DAILY_RUNS ?? 300);
export const LLM_DAILY_RUNS_PER_VISITOR = Number(process.env.LLM_DAILY_RUNS_PER_VISITOR ?? 8);
/** Runs allowed to wait for the single agent account before new ones are turned away. */
export const MAX_QUEUE = 10;
/** Number of reverse proxies in front of the server, so rate limits see the visitor's IP. */
export const TRUST_PROXY = Number(process.env.TRUST_PROXY ?? 0);
