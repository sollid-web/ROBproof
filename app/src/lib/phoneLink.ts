/**
 * Sign in with phone. The computer shows a QR code, the phone that holds the passkey approves, and from then on the
 * computer asks and the phone signs. The server only passes messages on (server/src/phoneLink.ts).
 */
import { useEffect, useState } from "react"
import { packAsk, type Ask } from "./ask"
import { SERVER_URL } from "./config"
import { Plain } from "./failure"
import { type OwnerPass, type OwnerSession } from "./owner"

const KEPT = "orbitguard.phoneLink"
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The link is over: nothing more can be asked or answered on it. */
export class Ended extends Plain {}

async function call<T>(path: string, key?: string, body?: object): Promise<T> {
	const res = await fetch(`${SERVER_URL}/api/phone${path}`, {
		method: body ? "POST" : "GET",
		cache: "no-store",
		headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
		body: body && JSON.stringify(body),
	})
	const answer = (await res.json().catch(() => ({}))) as T & { error?: string }
	if (res.ok) return answer
	const text = answer.error ?? "We couldn’t reach RobProof. Please try again."
	throw res.status === 404 || res.status === 410 ? new Ended(text) : new Plain(res.status === 429 ? "Too many tries in a short time. Wait a while, then try again." : text)
}
/** For asking again and again: a dropped connection is tried again next time, only the end of the link stops it. */
const unlessEnded = <T,>(p: Promise<T>) =>
	p.catch((e: unknown) => {
		if (e instanceof Ended) throw e
		return undefined
	})

// ------------------------------------------------------------------ the computer
export type PhoneView =
	| { stage: "scan"; url: string; code: string; cancel: () => void }
	/** `signing` once the owner has pressed Approve: from then on it can't be taken back. */
	| { stage: "ask"; awake: boolean; signing: boolean; cancel: () => void }
export type ShowPhone = (view: PhoneView | null) => void

type Answer = { ok: true; hash?: string; pass?: OwnerPass } | { ok: false; cancelled: boolean; error?: string }
type Seen =
	| { status: "waiting" | "refused" }
	| { status: "linked"; address: string; pass: OwnerPass; phoneAwake: boolean; ask: { n: number; state: "asked" | "signing" | "answered"; answer?: Answer } | null }
type Kept = { id: string; key: string }

// failure.ts knows these words: closing the dialog or refusing on the phone is a choice, not an error.
const cancelled = () => new Error("Request cancelled by user")

export async function linkPhone(show: ShowPhone): Promise<OwnerSession> {
	const { id, key, code } = await call<{ id: string; key: string; code: string }>("", undefined, {})
	let closed = false
	show({ stage: "scan", url: `${location.origin}/#phone=${id}`, code, cancel: () => (closed = true) })
	try {
		for (;;) {
			await wait(1_000)
			if (closed) {
				void call(`/${id}/end`, key, {}).catch(() => {})
				throw cancelled()
			}
			const seen = await unlessEnded(call<Seen>(`/${id}`, key)).catch(() => {
				throw new Plain("The code ran out of time. Sign in again to get a new one.")
			})
			if (seen?.status === "refused") throw cancelled()
			if (seen?.status === "linked") {
				sessionStorage.setItem(KEPT, JSON.stringify({ id, key } satisfies Kept))
				return phoneSession({ id, key }, seen.address, seen.pass, show)
			}
		}
	} finally {
		show(null)
	}
}

/** After a reload of this tab: the link it had, if it still stands. */
export async function resumePhone(show: ShowPhone): Promise<OwnerSession | null> {
	const kept = sessionStorage.getItem(KEPT)
	if (!kept) return null
	try {
		const link = JSON.parse(kept) as Kept
		const seen = await call<Seen>(`/${link.id}`, link.key)
		if (seen.status === "linked") return phoneSession(link, seen.address, seen.pass, show)
	} catch (e) {
		if (e instanceof Ended) sessionStorage.removeItem(KEPT)
	}
	return null
}

function phoneSession({ id, key }: Kept, address: string, first: OwnerPass, show: ShowPhone): OwnerSession {
	let pass: OwnerPass | undefined = first

	async function ask(what: Ask): Promise<Answer & { ok: true }> {
		const { n } = await call<{ n: number }>(`/${id}/asks`, key, { action: packAsk(what) })
		let stop = false
		const cancel = () => (stop = true)
		const asked = Date.now()
		let signing = 0
		show({ stage: "ask", awake: true, signing: false, cancel })
		try {
			for (;;) {
				await wait(1_000)
				const late = Date.now() - asked > 5 * 60_000
				if (!signing && (stop || late)) {
					const { dropped } = await call<{ dropped: boolean }>(`/${id}/asks/${n}/drop`, key, {})
					if (dropped) throw stop ? cancelled() : new Plain("Nobody approved it on your phone, so nothing was sent.")
				}
				const seen = await unlessEnded(call<Seen>(`/${id}`, key))
				if (seen?.status === "linked") {
					if (seen.ask?.n !== n) throw new Plain("Another request took its place, so this one was not sent.")
					if (seen.ask.answer) {
						const { answer } = seen.ask
						if (answer.ok) return answer
						throw answer.cancelled ? cancelled() : new Error(answer.error || "The phone could not do it")
					}
					if (seen.ask.state === "signing") signing ||= Date.now()
					show({ stage: "ask", awake: seen.phoneAwake, signing: !!signing, cancel })
				}
				if (signing && Date.now() - signing > 2 * 60_000) throw new Plain("Your phone didn’t say how it went. Look at your vault before you try again.")
			}
		} finally {
			show(null)
		}
	}
	const send = async (what: Ask) => {
		const { hash } = await ask(what)
		if (!hash) throw new Error("No transaction hash returned")
		return hash
	}

	return {
		kind: "passkey",
		address,
		label: "Signed in with phone",
		invoke: (vault, method, args) => send({ do: method, vault, args }),
		fund: (vault, amountXlm) => send({ do: "fund", vault, args: { amount: BigInt(Math.round(amountXlm * 1e7)) } }),
		async prove() {
			// The phone proved the account while signing in, so the first pass is already here.
			const ready = pass
			pass = undefined
			if (ready && ready.until > Date.now()) return ready
			const answer = await ask({ do: "prove" })
			if (!answer.pass) throw new Error("No pass returned")
			return answer.pass
		},
		stillLinked: () =>
			unlessEnded(call(`/${id}`, key)).then(
				() => true,
				() => {
					sessionStorage.removeItem(KEPT)
					return false
				},
			),
		async disconnect() {
			sessionStorage.removeItem(KEPT)
			await call(`/${id}/end`, key, {}).catch(() => {})
		},
	}
}

// ------------------------------------------------------------------ the phone
export const phone = {
	code: (id: string) => call<{ code: string }>(`/${id}/code`),
	approve: (id: string, pass: OwnerPass) => call<{ key: string }>(`/${id}/approve`, undefined, pass),
	refuse: (id: string) => call(`/${id}/refuse`, undefined, {}),
	next: (id: string, key: string) => unlessEnded(call<{ ask: { n: number; action: string } | null }>(`/${id}`, key)),
	claim: (id: string, key: string, n: number) => call(`/${id}/asks/${n}/claim`, key, {}),
	/** The computer is waiting for this, so a dropped connection is tried again. */
	async answer(id: string, key: string, n: number, answer: Answer) {
		for (let left = 5; ; left--) {
			try {
				return void (await call(`/${id}/asks/${n}/answer`, key, answer))
			} catch (e) {
				if (e instanceof Ended || left <= 0) throw e
				await wait(1_500)
			}
		}
	},
	end: (id: string, key: string) => call(`/${id}/end`, key, {}).catch(() => {}),
}

const idInAddress = () => /^#phone=([\w-]{20,})$/.exec(location.hash)?.[1]
/** Set when this page was opened from a computer's QR code. */
export function usePhoneId(): string | undefined {
	const [id, setId] = useState(idInAddress)
	useEffect(() => {
		const look = () => setId(idInAddress())
		window.addEventListener("hashchange", look)
		return () => window.removeEventListener("hashchange", look)
	}, [])
	return id
}
