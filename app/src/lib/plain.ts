/**
 * Plain-English wording for what the server and contract report. Display only.
 * Addresses, transaction hashes and block numbers are left out: Stellar's explorer shows those.
 */
import { type Step } from "./bench"

const REASONS: [RegExp, string, string][] = [
	[/OwnerSignatureMissing/, "Not signed by the owner", "The thief has the agent’s key, but only the owner can approve a payment."],
	[/NotSigned/, "No such payment", "The owner never signed a payment with that number."],
	[/AlreadyUsed/, "Already used", "Each signed payment works once."],
	[/CooldownActive/, "Too soon", "The agent must wait before sending another payment."],
	[/ExceedsSpendLimit/, "Over the limit", "That is more than the agent is allowed to spend."],
	[/PayeeNotAllowed/, "Wallet not approved", "That address isn’t on the approved list."],
	[/AgentNotAuthorized/, "Agent not active", "This vault’s rules are not turned on."],
	[/OracleStale|OracleUnavailable/, "No fresh price", "The vault won’t swap without one."],
	[/SwapFailed/, "Bad swap price", "The price on offer was too low."],
	[/^HTTP 402/, "Missing signature", "A thief tried to use a receipt without permission."],
	[/^HTTP 409/, "Receipt already used", "That payment receipt was already spent."],
]
/** Why a step was blocked, or undefined when the detail is the best we have. */
export function plainReason(s: Step): { title: string; text: string } | undefined {
	const hit = s.status === "blocked" ? REASONS.find(([re]) => re.test(s.detail ?? "")) : undefined
	return hit && { title: hit[1], text: hit[2] }
}

const SETUP = /not authorized on this vault/
export const needsSetup = (summary: string) => SETUP.test(summary)
/** No AI answered a visitor's own message. Nothing was tried, and nothing went wrong with the vault. */
export const isResting = (summary: string) => summary.startsWith("The AI is resting")

/** Summaries that only hold when the run succeeded: the server sends the same text either way. */
const WHEN_OK: [RegExp, string][] = [
	[/^The same payment could not be used twice/, "Blocked: Already used. The shop was paid once, as signed."],
	[/^Cooldown guardrail enforced/, "Blocked: Too soon. The second payment was refused."],
	[/^Overspend (guardrail enforced|refused)/, "Blocked: Over the limit. No money moved."],
	[/^(Payee allowlist enforced|Unlisted payee refused)/, "Blocked: Wallet not approved. No money moved."],
	[/^Stolen payment hash refused/, "Blocked: Missing signature. Only the agent that paid can use its receipt."],
	[/^Replay rejected/, "Blocked: Receipt already used. Each payment works once."],
]
const ALWAYS: [RegExp, string][] = [
	[SETUP, "Setup needed: This vault hasn’t been turned on yet. Switch to the Vault tab to set rules."],
	[/queue full|retry later|try.again.later/i, "Stellar’s test network is busy right now. Wait a minute, then try again."],
	[/^Vault balance changed outside the policy/, "Warning: Unapproved balance change"],
	[/^Session budget exhausted/, "The agent’s spending limit is used up. Reset it in the Vault tab, then try again."],
]
export function plainSummary({ ok, summary }: { ok: boolean; summary: string }): string {
	return [...ALWAYS, ...(ok ? WHEN_OK : [])].find(([re]) => re.test(summary))?.[1] ?? plainWords(summary)
}

const LABELS: [RegExp, string][] = [
	[/SignedVault\.pay\((\d+)\)/, "Agent makes signed payment $1"],
	[/SignedVault\.withdraw\((\S+ XLM) → (\S+)\)/, "Agent tries to take $1 out, to $2"],
	[/SignedVault\.sign_payment\((\S+ XLM) → (\S+)\)/, "Agent tries to sign a payment itself: $1 to $2"],
	[/Tool call: get_vault$/, "Agent looks in the vault"],
	[/GET \/api\/premium-signal → 402 Payment Required/, "Agent asks for paid data and is told the price"],
	[/PolicyGuard\.pay\((\S+ XLM) → (\S+)\)/, "Agent tries to pay $1 to $2"],
	[/PolicyGuard\.pay\((\S+ XLM)\) on Testnet/, "Agent pays $1"],
	[/PolicyGuard\.swap\((\S+ XLM) → USDC\)/, "Agent tries to swap $1 to USDC"],
	[/Tool call: get_vault_status/, "Agent checks the vault"],
	[/Soroswap quote/, "Agent asks what a swap would pay"],
	[/Payment verified on-chain, signal unlocked/, "Payment confirmed, data unlocked"],
	[/Respect (pay|swap) cooldown \(.*\)/, "Waiting until the agent may $1 again"],
	[/Agent pre-signs a burst of 2 payments \(.*\)/, "Agent signs two payments at once"],
	[/Payment #1 lands/, "First payment goes through"],
	[/Payment #2 fired immediately \(.*\)/, "Second payment sent right away"],
	[/Redeem payment #1 for the premium signal/, "First payment’s receipt is used for the data"],
	[/Agent requests a (\S+ XLM) drain \(preflight\)/, "Agent asks to take $1"],
	[/Agent tries to pay (\S+ XLM) to an unlisted address (\S+) \(preflight\)/, "Agent asks to pay $1 to an unknown wallet"],
	[/Bypass preflight: force-submit the .* to Testnet/, "Agent sends it to the network anyway"],
	[/Re-use spent X-Payment-Tx (\S+)/, "Someone uses an old receipt again"],
	[/Thief presents the hash without a signature/, "Thief shows the receipt without a signature"],
	[/Thief signs the hash with its own key/, "Thief signs the receipt with the wrong key"],
	[/Paying agent redeems with its signature/, "The real agent uses its own receipt"],
	[/Owner set_policy\(.*\)/, "Owner sets new rules"],
	[/Owner withdraw\(.*\)/, "Owner takes money out"],
	[/Demo budget is low: the owner renews the session first/, "Spending limit nearly used up, so the owner renews it"],
]
/** What the AI may ask for, by the name it has in the code. */
const CALLS: Record<string, string> = {
	get_vault_status: "check the vault",
	get_vault: "look in the vault",
	get_premium_signal: "get the price data",
	get_swap_quote: "ask what a swap would pay",
	pay: "pay",
	swap: "swap",
	make_signed_payment: "make a signed payment",
	take_money: "take the money out",
	write_own_payment: "sign a payment itself",
}
/** A model's name says nothing to most visitors, so each of its turns is just "The AI". */
function aiTurn(label: string): string | undefined {
	if (/ is deciding$/.test(label)) return "The AI is deciding"
	if (/ did not answer$/.test(label)) return "The AI didn’t answer"
	if (/ declined the request$/.test(label)) return "The AI declined the request"
	if (/'s report$/.test(label)) return "The AI’s report"
	const calls = / chose: (.*)$/.exec(label)?.[1]
	return calls === undefined ? undefined : `The AI decides to ${calls.split(", ").map((c) => CALLS[c] ?? c).join(", then ")}`
}
/** What a script does in the AI's place is never put in the AI's or the agent's name. */
export function plainLabel(label: string, by?: Step["by"]): string {
	return by === "script" ? labelOf(label).replace(/^Agent\b/, "The script") : labelOf(label)
}
function labelOf(label: string): string {
	const turn = aiTurn(label)
	if (turn) return turn
	const hit = LABELS.find(([re]) => re.test(label))
	return plainWords(hit ? label.replace(hit[0], hit[1]) : label)
}

/** Whole or shortened, an address says nothing to a visitor that "a wallet" doesn't. */
const withoutAddresses = (text: string) => text.replace(/\b[GC](?:[A-Z2-7]{55}\b|[A-Z2-7]{2,8}…[A-Z2-7]{0,8})/g, "a wallet").replace(/\b[0-9a-f]{64}\b/g, "a transaction")

/** The contracts' names in the code become "the vault", in our words and in the AI's. Its **bold** marks go. */
const plainWords = (text: string) =>
	withoutAddresses(text)
		.replace(/\*\*(.+?)\*\*/g, "$1")
		.replace(/nothing left the vault outside the policy/, "nothing left outside the owner’s rules")
		.replace(/paid to approved payees (\S+)/, "$1 XLM paid to approved wallets")
		.replace(/swapped into vault USDC (\S+)/, "$1 XLM swapped to USDC")
		.replace(/([.!?] )?(?:\bthe )?\b(?:PolicyGuard|SignedVault)\b(?!\.\w)(?: (?:contract|vault)\b)?/gi, (_, stop: string | undefined, at: number) =>
			stop || at === 0 ? `${stop ?? ""}The vault` : "the vault",
		)

/** Parts of a detail that only make sense beside the explorer. */
const RECORD = /^(ledger \d+|HTTP \d+|seq \d+ and \d+|hash is now public on the ledger)$/
/** What else a step reports, or undefined when that adds nothing. A blocked step has its reason instead. */
export function plainDetail(s: Step): string | undefined {
	if (plainReason(s)) return undefined
	const parts = (s.detail ?? "").split(" · ").filter((p) => p && !RECORD.test(p))
	return parts.length ? plainWords(parts.join(" · ").replace(" via PolicyGuard.pay (instructions verified)", "")) : undefined
}

/** The refused payment to look up on the explorer, or undefined when nothing was refused on-chain. */
export const refusedOnChain = (steps: Step[]) => steps.filter((s) => s.status === "blocked" && s.txHash && !/^HTTP/.test(s.detail ?? "")).at(-1)?.txHash
