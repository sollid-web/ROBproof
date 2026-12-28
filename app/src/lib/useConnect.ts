import { useEffect, useRef, useState } from "react"
import { useToast } from "../components/ui"
import { type Chain } from "./chain"
import { type AppConfig } from "./config"
import { explainFailure } from "./failure"
import { linkPhone, resumePhone, type PhoneView } from "./phoneLink"
import { type OwnerPass, type OwnerSession } from "./owner"

export type ConnectKind = "wallet" | "passkey-new" | "passkey-in" | "phone"
const TITLES: Record<ConnectKind, string> = {
	wallet: "Wallet connected",
	"passkey-new": "Passkey smart account deployed",
	"passkey-in": "Signed in with passkey",
	phone: "Signed in with your phone",
}
/** Closing the prompt is a choice, not a failure. */
const CANCELLED: Record<ConnectKind, { title: string; detail: string }> = {
	wallet: { title: "No wallet connected", detail: "You closed the wallet window. You can try again any time." },
	"passkey-new": { title: "No passkey created", detail: "The passkey request was closed or ran out of time. You can try again any time." },
	"passkey-in": { title: "Not signed in", detail: "The passkey request was closed or ran out of time. You can try again any time." },
	phone: { title: "Not signed in", detail: "Nothing was approved on your phone. You can try again any time." },
}
// Wallet + passkey kits are heavy: load them on demand.
const owner = () => import("./owner")

/** Owner session, shared by the header sheet and the owner deck. */
export function useConnect(cfg: AppConfig, chain: Chain) {
	const toast = useToast()
	const [session, setSession] = useState<OwnerSession | null>(null)
	const [connecting, setConnecting] = useState<ConnectKind | null>(null)

	/** What the phone dialog shows, or null while it is closed. */
	const [phone, setPhone] = useState<PhoneView | null>(null)

	// Silent restore on load: the phone this tab was linked to, or else a passkey on this device.
	useEffect(() => {
		void resumePhone(setPhone)
			.then((linked) => linked ?? owner().then((m) => m.signInPasskey(cfg, false)))
			.then((s) => s && setSession((current) => current ?? s))
			.catch(() => {})
	}, [cfg])

	// The phone can end the link at any time.
	useEffect(() => {
		if (!session?.stillLinked) return
		const id = setInterval(() => {
			void session.stillLinked!().then((linked) => {
				if (linked) return
				setSession((current) => (current === session ? null : current))
				toast({ kind: "info", title: "Signed out", detail: "The link to your phone has ended. Sign in again to continue." })
			})
		}, 15_000)
		return () => clearInterval(id)
	}, [session, toast])

	/** Resolves to true once a session is open. Failures are shown as a toast. */
	async function connect(kind: ConnectKind): Promise<boolean> {
		setConnecting(kind)
		try {
			const m = kind === "phone" ? null : await owner()
			const s = !m ? await linkPhone(setPhone) : kind === "wallet" ? await m.connectWallet(cfg, chain) : kind === "passkey-new" ? await m.createPasskey(cfg) : await m.signInPasskey(cfg, true)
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
	const pass = useRef<OwnerPass & { address: string }>(undefined)
	/**
	 * Shows the server that this account is the owner's. They approve once, then the pass is used until it runs out.
	 * `onAsk` runs just before a prompt opens; `renew` asks again when the server no longer knows the pass.
	 */
	async function ownerPass(onAsk: () => void, renew = false): Promise<string> {
		if (!session) throw new Error("Connect the vault’s owner first.")
		const kept = pass.current
		if (!renew && kept && kept.address === session.address && kept.until > Date.now()) return kept.token
		onAsk()
		pass.current = { address: session.address, ...(await session.prove()) }
		return pass.current.token
	}
	function disconnect() {
		pass.current = undefined
		void session?.disconnect()
		setSession(null)
	}
	return { session, connecting, connect, disconnect, ownerPass, phone }
}
export type Connection = ReturnType<typeof useConnect>
