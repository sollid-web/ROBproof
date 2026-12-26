import { useEffect, useState } from "react"
import { useToast } from "../components/ui"
import { type Chain } from "./chain"
import { type AppConfig } from "./config"
import { explainFailure } from "./failure"
import  { type OwnerSession } from "./owner"

export type ConnectKind = "wallet" | "passkey-new" | "passkey-in"
const TITLES: Record<ConnectKind, string> = {
	wallet: "Wallet connected",
	"passkey-new": "Passkey smart account deployed",
	"passkey-in": "Signed in with passkey",
}
/** Closing the prompt is a choice, not a failure. */
const CANCELLED: Record<ConnectKind, { title: string; detail: string }> = {
	wallet: { title: "No wallet connected", detail: "You closed the wallet window. You can try again any time." },
	"passkey-new": { title: "No passkey created", detail: "The passkey request was closed or ran out of time. You can try again any time." },
	"passkey-in": { title: "Not signed in", detail: "The passkey request was closed or ran out of time. You can try again any time." },
}
// Wallet + passkey kits are heavy: load them on demand.
const owner = () => import("./owner")

/** Owner session, shared by the header sheet and the owner deck. */
export function useConnect(cfg: AppConfig, chain: Chain) {
	const toast = useToast()
	const [session, setSession] = useState<OwnerSession | null>(null)
	const [connecting, setConnecting] = useState<ConnectKind | null>(null)

	// Silent passkey restore on load.
	useEffect(() => {
		owner()
			.then((m) => m.signInPasskey(cfg, false))
			.then((s) => s && setSession((current) => current ?? s))
			.catch(() => {})
	}, [cfg])

	/** Resolves to true once a session is open. Failures are shown as a toast. */
	async function connect(kind: ConnectKind): Promise<boolean> {
		setConnecting(kind)
		try {
			const m = await owner()
			const s = kind === "wallet" ? await m.connectWallet(cfg, chain) : kind === "passkey-new" ? await m.createPasskey(cfg) : await m.signInPasskey(cfg, true)
			if (!s) throw new Error("No smart account found for that passkey")
			setSession(s)
			toast({ kind: "ok", title: TITLES[kind] })
			return true
		} catch (e) {
			const f = explainFailure(e, "Something went wrong while connecting. Please try again.")
			toast(f.cancelled ? { kind: "info", ...CANCELLED[kind] } : { kind: "error", title: "Could not connect", detail: f.text })
			return false
		} finally {
			setConnecting(null)
		}
	}
	function disconnect() {
		void session?.disconnect()
		setSession(null)
	}
	return { session, connecting, connect, disconnect }
}
export type Connection = ReturnType<typeof useConnect>
