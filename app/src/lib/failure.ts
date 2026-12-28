/** What went wrong with an owner's request, in words an owner can act on. Raw errors go to the console only. */
export type Failure = { cancelled: boolean; text: string }
/** An error whose message is already written for the owner. */
export class Plain extends Error {}

/** The passkey prompt, the wallet picker and the wallets each say "the person closed me" in their own way. */
const CANCELLED = /not allowed by the user agent|timed out or was not allowed|closed the modal|(user|request|operation).{0,30}(rejected|declined|denied|cancell?ed|aborted)|(rejected|declined|denied|cancell?ed) by (the )?user/i

const KNOWN: [RegExp, string][] = [
	[/tx_?too_?late/i, "The time to approve ran out, so nothing was sent. Try again."],
	// Error 10 comes from the token here: PolicyGuard only uses it while a vault is being created.
	[/Error\(Contract, #10\)|insufficient balance/i, "There isn’t enough money for that. Check the balance and try a smaller amount."],
	[/Error\(Auth, InvalidAction\)/, "Only the vault’s owner can do this."],
	[/indexer request failed: 404|not found on-chain|No smart account found/i, "There’s no RobProof account for that passkey. Pick the passkey you used here before, or create a new one."],
	[/unverified birth provenance|indexer request/i, "We couldn’t confirm your account just now. Wait a moment and sign in again."],
	[/Rate limited/i, "Too many tries in a short time. Wait a while, then try again."],
	[/failed to fetch|networkerror|load failed|timeout of \d+/i, "We couldn’t reach the network. Check your connection and try again."],
	[/webauthn is not supported/i, "This browser doesn’t support passkeys. Try an up-to-date Chrome, Safari or Edge."],
]

/** The two kinds of vault number their own errors differently. */
const BY_VAULT = {
	allowance: [
		[/Error\(Contract, #1\)/, "The agent isn’t active on this vault."],
		[/Error\(Contract, #2\)/, "That amount isn’t valid. Enter a number above 0."],
		[/Error\(Contract, #3\)/, "Those limits aren’t valid. Enter a limit above 0."],
	],
	locked: [
		[/Error\(Contract, #1\)/, "This vault has no payment with that number."],
		[/Error\(Contract, #4\)/, "That payment was already made, so it can’t be cancelled."],
		[/Error\(Contract, #6\)/, "The vault didn’t accept those terms. Check the wallet, the amount and how long it stays open."],
		[/Error\(Contract, #7\)/, "That amount isn’t valid. Enter a number above 0."],
	],
} satisfies Record<string, [RegExp, string][]>

/** Wallets reject with plain objects as well as with Errors. */
function messageOf(e: unknown): string {
	if (typeof e === "string") return e
	const m = (e as { message?: unknown } | null)?.message
	return typeof m === "string" ? m : ""
}

export function explainFailure(e: unknown, otherwise: string, vault: keyof typeof BY_VAULT = "allowance"): Failure {
	const raw = messageOf(e)
	if (e instanceof Plain) return { cancelled: false, text: raw }
	if (CANCELLED.test(raw)) return { cancelled: true, text: "" }
	console.error("[RobProof]", e)
	return { cancelled: false, text: [...BY_VAULT[vault], ...KNOWN].find(([re]) => re.test(raw))?.[1] ?? otherwise }
}
