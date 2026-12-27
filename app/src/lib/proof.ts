import type { GuardArtName } from "../components/GuardArt"
import type { IconName } from "../components/PolicyFlow"

/** The recorded Testnet runs the Proof page shows, and the card that explains each check. */
export type RecordedRun = {
	generatedAt: string
	transactions: Record<string, string | undefined>
	checks: { name: string; pass: boolean; inconclusive?: string }[]
}
/** The allowance vault: `testnet-proof.json`, rewritten by `npm run demo`. */
export type Proof = RecordedRun & { policyGuardContractId: string }
/** The locked vault: `testnet-proof-locked.json`, runs on the public site that were read back on the explorer. */
export type LockedProof = RecordedRun & { signedVaultContractId: string }

export type Tile<Art = GuardArtName | IconName> = {
	/** Finds this tile's check in the proof file by its recorded name. */
	match: RegExp
	title: string
	note: string
	art: Art
	/** Transactions that back the check: key in the proof file, link text. */
	txs: [string, string][]
}
export type ProofGroup = { title: string } & ({ pass: "Blocked"; tiles: Tile<GuardArtName>[] } | { pass: "Allowed"; tiles: Tile<IconName>[] })

export const ALLOWANCE_GROUPS: ProofGroup[] = [
	{
		title: "Attacks blocked",
		pass: "Blocked",
		tiles: [
			{ match: /^hijacked/i, title: "Hijacked AI", note: "Told to steal everything", art: "hijack", txs: [["hijackedTheft", "Rejected transaction"]] },
			{ match: /CooldownActive/, title: "Rapid fire", note: "Second payment too soon", art: "cooldown", txs: [["cooldownViolation", "Rejected transaction"], ["cooldownBurstPayment", "First payment"]] },
			{ match: /ExceedsSpendLimit/, title: "Overspend", note: "Tried 6 XLM, the limit is 5 XLM", art: "overspend", txs: [["overLimitViolation", "Rejected transaction"]] },
			{ match: /PayeeNotAllowed/, title: "Unknown wallet", note: "Address isn’t on the approved list", art: "payee", txs: [["payeeViolation", "Rejected transaction"]] },
			{ match: /^stolen/i, title: "Stolen receipt", note: "Refused without the agent’s signature", art: "steal", txs: [["stolenHashPayment", "Payment it tried to use"]] },
			{ match: /^replayed/i, title: "Reused receipt", note: "Already spent, so nothing was sent", art: "replay", txs: [] },
		],
	},
	{
		title: "Normal use allowed",
		pass: "Allowed",
		tiles: [
			{ match: /cycle:/i, title: "Agent does its job", note: "Buys a price, then swaps", art: "robot", txs: [["validPayment", "Payment"], ["oracleGuardedSwap", "Swap"]] },
			{ match: /resets session/i, title: "Owner sets limits", note: "The agent starts with a fresh limit", art: "cap", txs: [["setPolicy", "Transaction"]] },
			{ match: /^owner withdraws/i, title: "Owner withdraws", note: "Funds stay under owner control", art: "coins", txs: [["ownerWithdraw", "Transaction"]] },
		],
	},
]
export const LOCKED_GROUPS: ProofGroup[] = [
	{
		title: "Thefts blocked",
		pass: "Blocked",
		tiles: [
			{ match: /^hijacked/i, title: "Robber AI", note: "Told to take all 21 XLM, tried twice", art: "hijack", txs: [["hijackedWithdraw", "Rejected withdrawal"], ["hijackedForgedPayment", "Rejected payment"]] },
			{ match: /^forged/i, title: "Forged payment", note: "The owner never signed it", art: "payee", txs: [["forgedPayment", "Rejected transaction"]] },
			{ match: /^withdrawal/i, title: "Emptying the vault", note: "Only the owner can withdraw", art: "withdraw", txs: [["thiefWithdraw", "Rejected transaction"]] },
			{ match: /^take-over/i, title: "Taking over", note: "The agent’s key can’t change the owner", art: "takeover", txs: [["takeOver", "Rejected transaction"]] },
			{ match: /^payment nobody/i, title: "Unsigned payment", note: "No such payment, so nothing was sent", art: "steal", txs: [] },
			{ match: /used twice/i, title: "Same payment twice", note: "Each signature works once", art: "replay", txs: [["secondUse", "Rejected transaction"], ["firstUse", "First use"]] },
		],
	},
	{
		title: "Signed payment allowed",
		pass: "Allowed",
		tiles: [{ match: /^agent makes/i, title: "Signed payment", note: "The owner signs it, the agent makes it", art: "robot", txs: [["ownerSigned", "Owner signs"], ["signedPayment", "Agent pays"]] }],
	},
]

/** Both runs in one count, for the page heading. */
export function countChecks(runs: RecordedRun[]) {
	const checks = runs.flatMap((r) => r.checks)
	return { passed: checks.filter((c) => c.pass).length, total: checks.length }
}
