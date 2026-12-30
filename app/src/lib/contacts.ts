/**
 * The names an owner gives to the wallets on their approved list. The vault holds the addresses, in public.
 * The names are private: they stay in this browser and travel only with an order, so the agent knows who is meant.
 */
import { type AppConfig } from "./config"
import { checkPayee, type Checked } from "./payees"

export type Contact = { name: string; address: string }
/** The server's own maximum (order.ts). */
export const MAX_NAME_CHARS = 30

type Store = Pick<Storage, "getItem" | "setItem">
const key = (vaultId: string) => `robproof.names.${vaultId}`
const tidy = (name: string) => name.normalize("NFC").replace(/\s+/g, " ").trim()

function savedNames(vaultId: string, store: Store): Record<string, string> {
	try {
		const saved: unknown = JSON.parse(store.getItem(key(vaultId)) ?? "{}")
		return saved && typeof saved === "object" ? Object.fromEntries(Object.entries(saved).filter(([, name]) => typeof name === "string")) : {}
	} catch {
		return {}
	}
}

/** The approved wallets with their names, if this browser knows them. */
export function contactsOf(cfg: Pick<AppConfig, "merchant">, vaultId: string, payees: string[], store: Store = localStorage): { address: string; name?: string }[] {
	const names = savedNames(vaultId, store)
	return payees.map((address) => ({ address, name: names[address] ?? (address === cfg.merchant ? "Demo shop" : undefined) }))
}

/** An empty name forgets it. */
export function saveName(vaultId: string, address: string, name: string, store: Store = localStorage) {
	const { [address]: _, ...others } = savedNames(vaultId, store)
	store.setItem(key(vaultId), JSON.stringify(name ? { ...others, [address]: tidy(name) } : others))
}

/** A name the agent can't mix up with another one. `address` is whose name it is, if it has one already. */
export function checkName(raw: string, list: { address: string; name?: string }[], address?: string): { name: string } | { error: string } {
	const name = tidy(raw)
	if (!name) return { error: "Give them a name first, like Ada or Corner shop." }
	if (name.length > MAX_NAME_CHARS) return { error: `Keep the name under ${MAX_NAME_CHARS + 1} characters.` }
	if (!/\p{L}/u.test(name)) return { error: "Use at least one letter, so your agent can’t mistake the name for an amount." }
	if (list.some((c) => c.address !== address && c.name?.toLowerCase() === name.toLowerCase())) return { error: `You already have someone called ${name}. Use another name.` }
	return { name }
}

export function checkContact(name: string, address: string, list: { address: string; name?: string }[], vaultId: string): Contact | { error: string } {
	const named = checkName(name, list)
	if ("error" in named) return named
	const checked: Checked = checkPayee(address, list.map((c) => c.address), vaultId)
	return "error" in checked ? checked : { ...named, ...checked }
}
