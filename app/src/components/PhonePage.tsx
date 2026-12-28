import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { checkAsk, type Checked } from "../lib/ask"
import { Chain } from "../lib/chain"
import { type AppConfig } from "../lib/config"
import { explainFailure, Plain } from "../lib/failure"
import { type OwnerSession } from "../lib/owner"
import { Ended, phone } from "../lib/phoneLink"
import { Spinner } from "./ui"
import "../phone.css"

const KEPT = "orbitguard.phoneKey"
const owner = () => import("../lib/owner")

type Stage = { at: "loading" } | { at: "confirm"; code: string } | { at: "linked"; key: string } | { at: "over"; title: string; text: string }

/** What a phone shows after scanning the QR code on a computer. The passkey stays on this phone. */
export default function PhonePage({ id, cfg }: { id: string; cfg: AppConfig }) {
	const [stage, setStage] = useState<Stage>({ at: "loading" })
	const [session, setSession] = useState<OwnerSession | null>(null)
	const over = (title: string, text: string) => {
		sessionStorage.removeItem(KEPT)
		setStage({ at: "over", title, text })
	}

	useEffect(() => {
		let current = true
		const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as { id: string; key: string } | null
		// An account this phone has used before opens by itself. Anything else waits for a tap.
		const known = owner().then((m) => m.signInPasskey(cfg, false)).catch(() => null)
		void Promise.all([known, kept?.id === id ? { key: kept.key } : phone.code(id)]).then(
			([s, link]) => {
				if (!current) return
				setSession(s)
				setStage("key" in link ? { at: "linked", key: link.key } : { at: "confirm", code: link.code })
			},
			(e: unknown) => current && over("This code can’t be used", e instanceof Plain ? e.message : "We couldn’t reach RobProof. Check your connection, then scan the code again."),
		)
		return () => {
			current = false
		}
	}, [cfg, id])

	if (stage.at === "loading") return <Page title="Opening RobProof…" />
	if (stage.at === "over")
		return (
			<Page title={stage.title}>
				<p className="muted">{stage.text}</p>
				<a className="btn" href="/">Open RobProof on this phone</a>
			</Page>
		)
	if (!("PublicKeyCredential" in window)) return <OtherBrowser />
	const signIn = async () => {
		const s = await (await owner()).signInPasskey(cfg, true)
		if (!s) throw new Error("No smart account found for that passkey")
		setSession(s)
		return s
	}
	if (stage.at === "confirm")
		return (
			<Confirm
				id={id}
				code={stage.code}
				session={session}
				signIn={signIn}
				onLinked={(key) => {
					sessionStorage.setItem(KEPT, JSON.stringify({ id, key }))
					setStage({ at: "linked", key })
				}}
				onOver={over}
			/>
		)
	return <Linked id={id} linkKey={stage.key} cfg={cfg} session={session} signIn={signIn} onOver={over} />
}

function Page({ title, children }: { title: string; children?: ReactNode }) {
	return (
		<main className="phone-page">
			<p className="phone-brand">RobProof</p>
			<h1>{title}</h1>
			{children}
		</main>
	)
}

/** Some scanner apps open links in a small browser of their own, which can't use passkeys. */
function OtherBrowser() {
	const [copied, setCopied] = useState(false)
	return (
		<Page title="Open this page in Chrome or Safari">
			<p className="muted">This browser can’t use your passkey. Copy the link and open it in the browser you made your passkey in.</p>
			<button className="btn btn-primary" type="button" onClick={() => void navigator.clipboard.writeText(location.href).then(() => setCopied(true), () => {})}>
				{copied ? "Link copied" : "Copy link"}
			</button>
		</Page>
	)
}

type Shared = { id: string; session: OwnerSession | null; signIn: () => Promise<OwnerSession>; onOver: (title: string, text: string) => void }

function Confirm({ id, code, session, signIn, onLinked, onOver }: Shared & { code: string; onLinked: (key: string) => void }) {
	const [busy, setBusy] = useState(false)
	const [problem, setProblem] = useState<string>()
	/** Each tap opens one passkey prompt: phones refuse a second one that no tap asked for. */
	async function next() {
		setBusy(true)
		setProblem(undefined)
		try {
			if (!session) return void (await signIn())
			const { key } = await phone.approve(id, await session.prove())
			onLinked(key)
		} catch (e) {
			if (e instanceof Ended) return onOver("This code can’t be used", e.message)
			const f = explainFailure(e, "Something went wrong. Please try again.")
			setProblem(f.cancelled ? "Nothing was approved. If this phone has no RobProof passkey, sign in on the device where you made it." : f.text)
		} finally {
			setBusy(false)
		}
	}
	return (
		<Page title="Does your computer show this number?">
			<strong className="phone-code num">{code}</strong>
			<p>Continue only if you opened RobProof on a computer yourself. If someone sent you this code, press No.</p>
			<p className="muted">
				{session ? "Confirm once more with your screen lock, and your account opens on the computer." : "You’ll use the passkey on this phone. It stays here: the computer can ask, but only this phone can sign."}
			</p>
			{problem && <p className="bad-text" role="alert">{problem}</p>}
			<button className="btn btn-primary" type="button" disabled={busy} onClick={() => void next()}>
				{busy ? <><Spinner /> Waiting for your passkey…</> : session ? "Yes, sign in on the computer" : "Yes, use my passkey"}
			</button>
			<button
				className="btn"
				type="button"
				disabled={busy}
				onClick={() => {
					void phone.refuse(id).catch(() => {})
					onOver("Stopped", "Nothing was signed in.")
				}}
			>
				No, stop
			</button>
		</Page>
	)
}

type Pending = { n: number; checked?: Checked; problem?: string }

function Linked({ id, linkKey, cfg, session, signIn, onOver }: Shared & { linkKey: string; cfg: AppConfig }) {
	const chain = useMemo(() => new Chain(cfg), [cfg])
	const [pending, setPending] = useState<Pending>()
	const [busy, setBusy] = useState(false)
	const [last, setLast] = useState<string>()
	const busyRef = useRef(false)
	const me = session?.address
	const done = useRef(onOver)
	done.current = onOver

	useEffect(() => {
		if (!me) return
		let current = true
		let shown = 0
		void (async () => {
			while (current) {
				try {
					const seen = busyRef.current ? undefined : await phone.next(id, linkKey)
					if (!current) return
					if (seen && !seen.ask) {
						shown = 0
						if (!busyRef.current) setPending(undefined)
					} else if (seen?.ask && seen.ask.n !== shown) {
						const { n, action } = seen.ask
						shown = n
						setLast(undefined)
						setPending({ n })
						const checked = await checkAsk(action, chain, me).then(
							(c) => ({ n, checked: c }),
							(e: unknown) => ({ n, problem: e instanceof Plain ? e.message : "We couldn’t check this request just now. Refuse it, then try again on your computer." }),
						)
						if (current) setPending(checked)
					}
				} catch (e) {
					if (current) done.current("Signed out", e instanceof Ended ? "Your computer is no longer signed in. To use it again, press Sign in there and scan the new code." : "Something went wrong.")
					return
				}
				await new Promise((r) => setTimeout(r, 1_500))
			}
		})()
		return () => {
			current = false
		}
	}, [id, linkKey, chain, me])

	async function finish(work: () => Promise<string>) {
		busyRef.current = true
		setBusy(true)
		try {
			setLast(await work())
		} catch (e) {
			if (e instanceof Ended) return onOver("Signed out", "Your computer is no longer signed in.")
			setLast(explainFailure(e, "Something went wrong. Please try again.").text || "Nothing was approved.")
		} finally {
			setPending(undefined)
			busyRef.current = false
			setBusy(false)
		}
	}
	const approve = ({ n, checked }: Pending) =>
		finish(async () => {
			await phone.claim(id, linkKey, n)
			let result: Awaited<ReturnType<Checked["run"]>>
			try {
				result = await checked!.run(session!)
			} catch (e) {
				const f = explainFailure(e, "It didn’t go through. Your computer shows more.")
				await phone.answer(id, linkKey, n, { ok: false, cancelled: f.cancelled, error: e instanceof Error ? e.message : "" })
				return f.cancelled ? "You didn’t approve it, so nothing was sent." : f.text
			}
			await phone.answer(id, linkKey, n, { ok: true, ...result })
			return "Done. You can go on at your computer."
		})
	const refuse = ({ n }: Pending) =>
		finish(async () => {
			await phone.answer(id, linkKey, n, { ok: false, cancelled: true })
			return "Refused. Nothing was sent."
		})

	if (!session)
		return (
			<Page title="Continue with your passkey">
				<p className="muted">This page was reloaded. Use your passkey once more to keep approving for your computer.</p>
				{last && <p className="bad-text" role="alert">{last}</p>}
				<button className="btn btn-primary" type="button" disabled={busy} onClick={() => void finish(async () => (await signIn(), ""))}>
					Use my passkey
				</button>
			</Page>
		)
	if (pending)
		return (
			<Page title={pending.problem ? "This can’t be approved" : (pending.checked?.title ?? "Checking what your computer asked…")}>
				{pending.problem && <p className="bad-text" role="alert">{pending.problem}</p>}
				{pending.checked?.lines.map((l) => <p key={l} className="phone-line">{l}</p>)}
				{pending.checked?.wallets && (
					<div className="phone-line">
						<p>{pending.checked.wallets.label}</p>
						<ul className="phone-wallets mono">
							{pending.checked.wallets.list.map((w) => <li key={w}>{w}</li>)}
						</ul>
					</div>
				)}
				{pending.checked && (
					<button className="btn btn-primary" type="button" disabled={busy} onClick={() => void approve(pending)}>
						{busy ? <><Spinner /> Approving…</> : "Approve"}
					</button>
				)}
				<button className="btn" type="button" disabled={busy} onClick={() => void refuse(pending)}>
					Refuse
				</button>
			</Page>
		)
	return (
		<Page title="You’re signed in on your computer">
			<p role="status">{last || "Keep this page open. When you do something on the computer, you approve it here."}</p>
			<button
				className="btn"
				type="button"
				onClick={() => {
					void phone.end(id, linkKey)
					onOver("Signed out", "Your computer is no longer signed in.")
				}}
			>
				Sign out the computer
			</button>
		</Page>
	)
}
