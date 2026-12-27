import { StrKey } from "@stellar/stellar-sdk"
import { useEffect, useState } from "react"
import { type Chain } from "./chain"
import { findVaults } from "./config"

/** Saved in place of an address when the owner chose to look at the demo vault. */
const DEMO = "demo"

export type OwnVault = {
	/** The owner's open vault, or null while the demo vault is shown. */
	id: string | null
	/** Every vault the server found for this owner, newest first: undefined while it looks, null when it couldn't. */
	vaults: string[] | null | undefined
	open: (id: string) => void
	/** Opens a vault by its address, or says why not. */
	openByAddress: (address: string) => Promise<string | undefined>
	showDemo: () => void
	lookAgain: () => void
}

/**
 * The app opens the demo vault, or a vault that Stellar says belongs to the connected account.
 * Anyone else's vault stays closed here, whatever address is typed or saved in the browser.
 */
export function useOwnVault({ chain, kind, storageKey, demoVault, you }: { chain: Chain; kind: "vaults" | "signed-vaults"; storageKey: string; demoVault: string | null; you: string | undefined }): OwnVault {
	const [opened, setOpened] = useState<{ id: string; owner: string }>()
	const [found, setFound] = useState<{ owner: string; vaults: string[] | null }>()
	const [tries, setTries] = useState(0)

	useEffect(() => {
		if (!you) return
		let current = true
		const saved = localStorage.getItem(storageKey)
		// Before "demo", choosing the demo vault saved its address.
		const wantsDemo = () => [DEMO, demoVault].includes(localStorage.getItem(storageKey))
		const show = (id: string) => current && !wantsDemo() && setOpened((now) => (now?.owner === you ? now : { id, owner: you }))
		const savedIsMine = saved && StrKey.isValidContract(saved) && !wantsDemo() ? ownerOf(chain, saved).then((o) => o === you) : Promise.resolve(false)
		void savedIsMine.then((mine) => mine && show(saved!))
		void findVaults(you, kind)
			.catch(() => null)
			.then(async (vaults) => {
				if (!current) return
				setFound({ owner: you, vaults })
				if (vaults?.[0] && !(await savedIsMine)) show(vaults[0])
			})
		return () => {
			current = false
		}
	}, [chain, kind, storageKey, demoVault, you, tries])

	const open = (id: string) => {
		if (!you) return
		localStorage.setItem(storageKey, id)
		setOpened({ id, owner: you })
	}
	return {
		id: opened && opened.owner === you ? opened.id : null,
		vaults: found && found.owner === you ? found.vaults : undefined,
		open,
		openByAddress: async (address) => {
			if (!StrKey.isValidContract(address)) return "That isn’t a vault’s address. It starts with C and has 56 characters."
			if (!you) return "Connect the account that owns this vault first."
			const owner = await ownerOf(chain, address)
			if (!owner) return "We couldn’t find a vault at that address. Check it and try again."
			if (owner !== you) return "That vault belongs to someone else. Here you can open only your own."
			open(address)
		},
		showDemo: () => {
			localStorage.setItem(storageKey, DEMO)
			setOpened(undefined)
		},
		lookAgain: () => setTries((n) => n + 1),
	}
}

const ownerOf = (chain: Chain, vault: string) => chain.read(vault, "owner").then(String, () => undefined)

/** The owner's other vaults, with a name for each: the oldest is number 1. */
export function otherVaults({ id, vaults }: Pick<OwnVault, "id" | "vaults">): { id: string; name: string }[] {
	const all = vaults ?? []
	return all.map((v, i) => ({ id: v, name: all.length > 1 ? ` ${all.length - i}` : "" })).filter((v) => v.id !== id)
}
