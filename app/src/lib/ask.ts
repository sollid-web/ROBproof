/**
 * What a computer may ask of the phone it is linked to. The computer could be anyone's, so the phone believes nothing it
 * says: it checks every value here, writes its own description, and signs exactly what it described.
 */
import { StrKey } from "@stellar/stellar-sdk"
import { type Chain } from "./chain"
import { findVaults } from "./config"
import { Plain } from "./failure"
import { type OwnerMethod, type OwnerSession } from "./owner"
import { MAX_PAYEES } from "./payees"
import { exactXlm, summary } from "./signed"

export type Ask = { do: "prove" } | { do: "fund" | OwnerMethod; vault: string; args: Record<string, unknown> }

export const packAsk = (ask: Ask) => JSON.stringify(ask, (_, v: unknown) => (typeof v === "bigint" ? { $n: String(v) } : v))
const unpack = (raw: string) =>
	JSON.parse(raw, (_, v: unknown) => {
		const n = (v as { $n?: unknown } | null)?.$n
		return typeof n === "string" && /^\d{1,39}$/.test(n) ? BigInt(n) : v
	}) as { do?: unknown; vault?: unknown; args?: Record<string, unknown> }

/** `wallets` are shown in full: the owner compares them before signing. */
export type Checked = { title: string; lines: string[]; wallets?: { label: string; list: string[] }; run: (s: OwnerSession) => Promise<{ hash?: string; pass?: Awaited<ReturnType<OwnerSession["prove"]>> }> }

const refuse = () => new Plain("Your computer asked for something this page doesn’t allow. Nothing was signed.")
const positive = (v: unknown): bigint => {
	if (typeof v !== "bigint" || v <= 0n) throw refuse()
	return v
}
const whole = (v: unknown): bigint => {
	if (typeof v !== "bigint") throw refuse()
	return v
}
const wallet = (v: unknown): string => {
	if (typeof v !== "string" || !(StrKey.isValidEd25519PublicKey(v) || StrKey.isValidContract(v))) throw refuse()
	return v
}

export async function checkAsk(raw: string, chain: Chain, me: string): Promise<Checked> {
	const { cfg } = chain
	let ask: ReturnType<typeof unpack>
	try {
		ask = unpack(raw)
	} catch {
		throw refuse()
	}
	if (ask.do === "prove") return { title: "Confirm that this account is yours", lines: ["No money moves."], run: async (s) => ({ pass: await s.prove() }) }

	const { vault, args = {} } = ask
	if (typeof vault !== "string" || !StrKey.isValidContract(vault)) throw refuse()
	// Only RobProof can create a vault at these addresses, so a look-alike is never on the list.
	const [allowance, locked, owner] = await Promise.all([findVaults(me, "vaults"), cfg.signed ? findVaults(me, "signed-vaults") : ([] as string[]), chain.read(vault, "owner").catch(() => undefined)])
	const isLocked = locked.includes(vault)
	if (owner !== me || (!isLocked && !allowance.includes(vault))) throw new Plain("Your computer asked about a vault that isn’t yours. Nothing was signed.")
	const name = isLocked ? "your locked vault" : "your vault"
	const invoke = (method: OwnerMethod, checked: Record<string, unknown>) => async (s: OwnerSession) => ({ hash: await s.invoke(vault, method, checked, isLocked ? cfg.signed!.wasmHash : undefined) })

	if (ask.do === "fund") {
		const amount = positive(args.amount)
		if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw refuse()
		return { title: `Move ${exactXlm(amount)} into ${name}`, lines: ["It comes from your RobProof account."], run: async (s) => ({ hash: await s.fund(vault, Number(amount) / 1e7) }) }
	}
	if (ask.do === "withdraw") {
		const amount = positive(args.amount)
		if (args.to !== me || (args.token !== cfg.token && args.token !== cfg.quoteToken)) throw refuse()
		const text = args.token === cfg.token ? exactXlm(amount) : exactXlm(amount).replace("XLM", "USDC")
		return { title: `Take ${text} out of ${name}`, lines: ["It goes to your own RobProof account."], run: invoke("withdraw", { token: args.token, to: me, amount }) }
	}
	const agentName = (a: string) => (a === cfg.agent ? "the RobProof agent" : "your own agent")
	if (!isLocked && ask.do === "revoke") {
		const agent = wallet(args.agent)
		return { title: `Turn off ${agentName(agent)}`, lines: ["It can’t spend from your vault until you save rules for it again."], run: invoke("revoke", { agent }) }
	}
	if (!isLocked && ask.do === "set_policy") {
		const agent = wallet(args.agent), max_spend = positive(args.max_spend), cooldown_ms = whole(args.cooldown_ms)
		if (!Array.isArray(args.payees) || args.payees.length > MAX_PAYEES) throw refuse()
		const payees = args.payees.map(wallet)
		return {
			title: `Save rules for ${agentName(agent)}`,
			lines: [
				`It may spend ${exactXlm(max_spend)} in all.`,
				`It must wait ${Number(cooldown_ms) / 1000} seconds between payments.`,
				...(agent === cfg.agent ? [] : [`Agent: ${agent}`]),
				...(payees.length ? [] : ["It may not pay anyone."]),
			],
			wallets: payees.length ? { label: "It may pay only:", list: payees } : undefined,
			run: invoke("set_policy", { agent, max_spend, cooldown_ms, payees }),
		}
	}
	if (isLocked && ask.do === "sign_payment") {
		const { note, uses } = args
		if (typeof note !== "string" || typeof uses !== "number" || !Number.isInteger(uses) || uses < 1) throw refuse()
		const terms = { agent: wallet(args.agent), to: wallet(args.to), amount: positive(args.amount), note, expires_at: positive(args.expires_at), uses, every_s: whole(args.every_s) }
		return {
			title: "Sign a payment",
			lines: [
				summary(terms),
				`For: ${note}`,
				`Open until ${new Date(Number(terms.expires_at) * 1000).toLocaleString()}.`,
				terms.agent === cfg.agent ? "The RobProof agent can make it." : `Only this agent can make it: ${terms.agent}`,
			],
			wallets: { label: "Paid to:", list: [terms.to] },
			run: invoke("sign_payment", terms),
		}
	}
	if (isLocked && ask.do === "cancel") {
		const id = positive(args.id)
		return { title: `Cancel payment ${id}`, lines: ["The agent can no longer make it."], run: invoke("cancel", { id }) }
	}
	if (isLocked && ask.do === "cancel_all") return { title: "Cancel every open payment", lines: ["The agent can’t make any payment until you sign a new one."], run: invoke("cancel_all", {}) }
	throw refuse()
}
