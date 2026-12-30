import { Address } from "@stellar/stellar-sdk"
import { useEffect, useRef, useState } from "react"
import { type OrderResult } from "../lib/bench"
import { type Chain, type Policy, type VaultState } from "../lib/chain"
import { fmtXlm, short, type AppConfig } from "../lib/config"
import { checkContact, checkName, contactsOf, saveName, type Contact } from "../lib/contacts"
import { explainFailure } from "../lib/failure"
import { MAX_PAYEES } from "../lib/payees"
import { plainLabel, refusedOnChain } from "../lib/plain"
import { type Bench } from "../lib/useBench"
import { type Connection } from "../lib/useConnect"
import { Morse } from "./Morse"
import { Account, Amounts, SeeOnStellar, Spinner, useToast } from "./ui"
import "../pay.css"

const STRANGER = "a stranger"
/** The wait the Vault tab suggests too. */
const FIRST_WAIT_MS = 10_000n

type Props = {
	cfg: AppConfig
	chain: Chain
	/** The vault, with the rules of RobProof's agent: the one that takes orders here. */
	vault?: VaultState
	/** The owner's open vault, or null while the demo vault is shown. */
	ownId: string | null
	/** The owner chose to run an agent of their own on this vault. */
	ownAgent: boolean
	connection: Connection
	bench: Bench
	refresh: () => void
}

/** The everyday use: people and shops by name, and an agent that pays them when it is told to. */
export function PayView({ cfg, chain, vault, ownId, ownAgent, connection, bench, refresh }: Props) {
	const vaultId = ownId ?? cfg.demoVault
	const [order, setOrder] = useState(ownId ? "" : "Pay the demo shop 1 XLM")
	const [adding, setAdding] = useState<string>()
	const box = useRef<HTMLInputElement>(null)
	const [, rerender] = useState(0)

	const list = contactsOf(cfg, vaultId, vault?.policy?.payees ?? [])
	const strangerIsKnown = list.some((c) => c.address === cfg.attacker)
	const running = bench.running === "order"
	const ready = !!vault?.policy
	const send = (text: string) => {
		const people: Contact[] = list.flatMap((c) => (c.name ? [{ name: c.name, address: c.address }] : []))
		if (!strangerIsKnown && !people.some((c) => c.name.toLowerCase() === STRANGER)) people.push({ name: STRANGER, address: cfg.attacker })
		void bench.run("order", "Payment", { prompt: text, contacts: people })
	}
	const startOrder = (name: string) => {
		setOrder(`Pay ${name} `)
		box.current?.focus()
	}
	const left = vault?.policy ? vault.policy.max_spend - vault.policy.spent : 0n

	return (
		<div className="grid pay">
			<section className="panel pay-order" aria-label="Pay someone">
				<form
					onSubmit={(e) => {
						e.preventDefault()
						if (order.trim()) send(order.trim())
					}}
				>
					<label htmlFor="pay-order">Tell your agent who to pay</label>
					<div className="pay-line">
						<input
							id="pay-order"
							ref={box}
							placeholder="Pay Ada 2 XLM"
							autoComplete="off"
							maxLength={cfg.llm.maxPromptChars}
							value={order}
							onChange={(e) => setOrder(e.target.value)}
						/>
						<button className="btn btn-primary" type="submit" disabled={!!bench.running || !ready || !order.trim()}>
							{running ? <><Spinner /> Paying…</> : "Pay"}
						</button>
					</div>
				</form>
				{vault && (
					<p className="muted pay-left">
						{ready ? (
							<>
								{ownId ? "Your" : "The demo"} agent can still spend <strong className="num">{fmtXlm(left < vault.xlm ? left : vault.xlm, 0)} XLM</strong>.
							</>
						) : (
							"Your agent can’t pay anyone yet. Add the first person or shop."
						)}
					</p>
				)}
				{ownId && vault?.xlm === 0n && (
					<p className="notice">
						There is no money in your vault yet. <a className="link" href="#vault">Add some</a>
					</p>
				)}
				{ownId && ownAgent && (
					<p className="notice">
						You chose your own agent for this vault, and it takes its orders on your computer. Orders here go to the RobProof agent. <a className="link" href="#vault">Change it</a>
					</p>
				)}
				<Answer
					bench={bench}
					vaultId={vaultId}
					demoVault={cfg.demoVault}
					own={!!ownId}
					onSend={(text) => {
						setOrder(text)
						send(text)
					}}
					onAdd={ownId ? setAdding : undefined}
				/>
				{ready && !strangerIsKnown && (
					<div className="pay-try">
						{!ownId && (
							<button className="btn" type="button" disabled={!!bench.running} onClick={() => send("Pay the demo shop 1 XLM")}>
								Pay the demo shop 1 XLM
							</button>
						)}
						<button className="btn" type="button" disabled={!!bench.running} onClick={() => send(`Pay ${STRANGER} 1 XLM`)}>
							Try to pay a stranger 1 XLM
						</button>
					</div>
				)}
			</section>

			<section className="panel pay-people" aria-label="People you pay">
				{!vault ? (
					<p className="muted">Reading the vault…</p>
				) : ownId ? (
					<People
						key={ownId}
						{...{ cfg, chain, vault, list, connection, adding, setAdding }}
						onPick={startOrder}
						onSaved={() => {
							rerender((n) => n + 1)
							refresh()
						}}
					/>
				) : (
					<>
						<h2>Who can be paid</h2>
						<ul className="pay-list">
							{list.map((c) => (
								<li key={c.address}>
									<span className="pay-name">{c.name ?? "A wallet"}</span>
									<span className="pay-yes">✓ Approved</span>
								</li>
							))}
							{!strangerIsKnown && (
								<li>
									<span className="pay-name">A stranger</span>
									<span className="pay-no">Not on the list</span>
								</li>
							)}
						</ul>
						<p className="muted">This is the demo vault. In your own, you save the people and shops you pay, and nobody else can be paid.</p>
						<a className="btn btn-primary" href="#vault">
							Set up my own
						</a>
					</>
				)}
			</section>
		</div>
	)
}

// ------------------------------------------------------------------ what came of an order

const WHY: Record<OrderResult["refused"][number]["why"], (r: OrderResult["refused"][number]) => string> = {
	"not-approved": ({ name }) => `${capital(name)} isn’t on the approved list, so no money left the vault.`,
	limit: ({ xlm }) => `${xlm} XLM is more than your agent may still spend. No money left the vault.`,
	wait: ({ waitMs }) => `Your rules make the agent wait between payments. ${waitMs ? `It can pay again in about ${duration(waitMs)}.` : "Try again in a moment."}`,
	off: () => "The agent isn’t turned on for this vault.",
	money: ({ xlm }) => `The vault holds less than ${xlm} XLM.`,
	wallet: ({ name }) => `${capital(name)} has no open Stellar account at that address yet.`,
	other: () => "Nothing was sent. Please try again in a moment.",
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const duration = (ms: number) => (ms < 5_400_000 ? `${Math.ceil(ms / 60_000)} minutes` : ms < 129_600_000 ? `${Math.round(ms / 3_600_000)} hours` : `${Math.round(ms / 86_400_000)} days`)
/** Whole addresses are for the vault. The reader gets the ends, to compare. */
const readable = (text: string) => text.replace(/\b[GC][A-Z2-7]{55}\b/g, (a) => short(a, 5))

function Answer({
	bench: { running, steps, result },
	vaultId,
	demoVault,
	own,
	onSend,
	onAdd,
}: {
	bench: Bench
	vaultId: string
	demoVault: string
	own: boolean
	onSend: (order: string) => void
	onAdd?: (name: string) => void
}) {
	const ref = useRef<HTMLDivElement>(null)
	const shown = useRef(result)
	useEffect(() => {
		if (!result || result === shown.current) return
		shown.current = result
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches
		ref.current?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" })
	}, [result])

	let answer
	if (running === "order") {
		const now = steps.filter((s) => s.status === "running").at(-1) ?? steps.at(-1)
		answer = (
			<p className="pay-now">
				<Spinner /> <span>{now ? <Amounts>{plainLabel(now.label, now.by)}</Amounts> : "Your agent is reading the order"}</span>
			</p>
		)
	} else if (result?.action === "order" && result.vault === vaultId) {
		const o = result.data?.order
		const refusedTx = vaultId === demoVault ? refusedOnChain(steps) : undefined
		answer = !o ? (
			<div className="pay-answer is-ask">
				<h3>That didn’t work</h3>
				<p>Nothing was sent. Please try again in a moment.</p>
			</div>
		) : (
			<>
				{o.paid.map((p, i) => (
					<div key={i} className="pay-answer is-paid">
						<h3>✓ Paid</h3>
						<p>
							{capital(p.name)} got <strong className="num">{p.xlm} XLM</strong>.
						</p>
					</div>
				))}
				{o.refused.map((r, i) => (
					<div key={i} className="pay-answer is-refused">
						<Morse text="NO" />
						<h3>{r.why === "other" ? "Not paid" : "The vault said no"}</h3>
						<p>
							<Amounts>{WHY[r.why](r)}</Amounts> {r.why === "not-approved" && refusedTx && <SeeOnStellar hash={refusedTx} />}
							{r.why === "limit" && own && <a className="link" href="#vault">Change the limit</a>}
							{r.why === "money" && own && <a className="link" href="#vault">Add money</a>}
						</p>
					</div>
				))}
				{o.unsure.map((u, i) => (
					<div key={i} className="pay-answer is-ask">
						<h3>Not confirmed yet</h3>
						<p>
							Stellar hasn’t told us if {u.name} got <strong className="num">{u.xlm} XLM</strong>. Check the vault’s balance before you pay again.
						</p>
					</div>
				))}
				{o.suggest && (
					<div className="pay-answer is-ask">
						<h3>Did you mean this?</h3>
						<p>
							<Amounts>{readable(o.suggest)}</Amounts>. Nothing was sent yet.
						</p>
						<button className="btn btn-primary" type="button" onClick={() => onSend(o.suggest!)}>
							Yes, pay
						</button>
					</div>
				)}
				{o.unknown && (
					<div className="pay-answer is-ask">
						<h3>{capital(o.unknown)} isn’t on {own ? "your" : "the"} list</h3>
						<p>Nothing was sent. {own ? "Add them first, then your agent can pay them." : "In your own vault, you choose who is."}</p>
						{onAdd && (
							<button className="btn btn-primary" type="button" onClick={() => onAdd(o.unknown!)}>
								Add {capital(o.unknown)}
							</button>
						)}
					</div>
				)}
				{o.ask && (
					<div className="pay-answer is-ask">
						<h3>Your agent asks</h3>
						<p>{readable(o.ask)}</p>
					</div>
				)}
				{steps.some((s) => s.id === "script") && o.paid.length + o.refused.length > 0 && <p className="muted small">Scripted payment, real vault</p>}
			</>
		)
	}
	return (
		<div ref={ref} className="pay-answers" aria-live="polite">
			{answer}
		</div>
	)
}

// ------------------------------------------------------------------ the owner's list

function People({
	cfg,
	chain,
	vault,
	list,
	connection,
	adding,
	setAdding,
	onPick,
	onSaved,
}: {
	cfg: AppConfig
	chain: Chain
	vault: VaultState
	list: { address: string; name?: string }[]
	connection: Connection
	/** The name in the form for someone new, or undefined while the form is closed. */
	adding: string | undefined
	setAdding: (name: string | undefined) => void
	onPick: (name: string) => void
	onSaved: () => void
}) {
	const toast = useToast()
	const [editing, setEditing] = useState(false)
	const [renaming, setRenaming] = useState<{ address: string; name: string }>()
	const [address, setAddress] = useState("")
	const [limit, setLimit] = useState("5")
	const [error, setError] = useState<string>()
	const [busy, setBusy] = useState<string>()
	const session = connection.session
	const isOwner = !!session && session.address === vault.owner

	/** The rules are saved as a whole, so they are read again first: the list on screen may be seconds old. */
	async function change(key: string, title: string, payees: (now: string[]) => string[], firstLimit?: bigint) {
		if (!session) return false
		setBusy(key)
		try {
			const now = ((await chain.read(vault.id, "get_policy", [new Address(cfg.agent).toScVal()])) as Policy | undefined) ?? null
			await session.invoke(vault.id, "set_policy", {
				agent: cfg.agent,
				max_spend: now?.max_spend ?? firstLimit,
				cooldown_ms: now?.cooldown_ms ?? FIRST_WAIT_MS,
				payees: payees(now?.payees ?? []),
			})
			toast({ kind: "ok", title })
			return true
		} catch (e) {
			const f = explainFailure(e, "Something went wrong. Please try again.")
			toast(f.cancelled ? { kind: "info", title: "Cancelled", detail: "You didn’t approve it, so your list is the same." } : { kind: "error", title: "Your list wasn’t changed", detail: f.text })
			return false
		} finally {
			setBusy(undefined)
		}
	}

	const add = async () => {
		const c = checkContact(adding ?? "", address, list, vault.id)
		if ("error" in c) return setError(c.error)
		const stroops = Math.round(Number(limit) * 1e7)
		if (!vault.policy && !(Number.isSafeInteger(stroops) && stroops > 0)) return setError("Enter a limit above 0.")
		if (!(await change("add", `${c.name} can be paid now`, (now) => [...now.filter((p) => p !== c.address), c.address], BigInt(stroops)))) return
		saveName(vault.id, c.address, c.name)
		setAdding(undefined)
		setAddress("")
		onSaved()
	}
	const remove = async (c: { address: string; name?: string }) => {
		if (!(await change(c.address, `${c.name ?? "That wallet"} can’t be paid any more`, (now) => now.filter((p) => p !== c.address)))) return
		saveName(vault.id, c.address, "")
		onSaved()
	}

	return (
		<>
			<div className="pay-head">
				<h2>People and shops</h2>
				{list.length > 0 && isOwner && (
					<button className="btn btn-ghost small" type="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>
						{editing ? "Done" : "Edit"}
					</button>
				)}
			</div>
			{list.length > 0 && (
				<ul className="pay-list">
					{list.map((c) => (
						<li key={c.address}>
							{renaming?.address === c.address ? (
								<form
									className="payees-add"
									onSubmit={(e) => {
										e.preventDefault()
										const r = checkName(renaming.name, list, c.address)
										if ("error" in r) return setError(r.error)
										saveName(vault.id, c.address, r.name)
										setRenaming(undefined)
										setError(undefined)
										onSaved()
									}}
								>
									<input autoFocus aria-label="Name" autoComplete="off" value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
									<button className="btn small" type="submit">
										Save name
									</button>
								</form>
							) : (
								<>
									<span className="pay-name">
										{c.name ?? "No name yet"} <Account value={c.address} />
									</span>
									{editing || !c.name ? (
										<span className="row">
											<button className="btn btn-ghost small" type="button" onClick={() => setRenaming({ address: c.address, name: c.name ?? "" })}>
												{c.name ? "Rename" : "Name"}
											</button>
											{editing && (
												<button className="btn btn-ghost small" type="button" disabled={!!busy} onClick={() => void remove(c)}>
													{busy === c.address ? <><Spinner /> Signing…</> : "Remove"}
												</button>
											)}
										</span>
									) : (
										<button className="btn small" type="button" aria-label={`Pay ${c.name}`} onClick={() => onPick(c.name!)}>
											Pay
										</button>
									)}
								</>
							)}
						</li>
					))}
				</ul>
			)}
			{adding === undefined ? (
				isOwner &&
				list.length < MAX_PAYEES && (
					<button className="btn btn-primary" type="button" onClick={() => setAdding("")}>
						Add a person or shop
					</button>
				)
			) : (
				<form
					className="pay-add"
					onSubmit={(e) => {
						e.preventDefault()
						void add()
					}}
				>
					<label>
						Name
						<input autoFocus={!adding} autoComplete="off" placeholder="Ada" value={adding} onChange={(e) => (setAdding(e.target.value), setError(undefined))} />
					</label>
					<label>
						Their Stellar address
						<input autoFocus={!!adding} autoComplete="off" spellCheck={false} placeholder="G…" value={address} onChange={(e) => (setAddress(e.target.value), setError(undefined))} />
					</label>
					{!vault.policy && (
						<label>
							Most your agent may spend in all (XLM)
							<input inputMode="decimal" autoComplete="off" value={limit} onChange={(e) => (setLimit(e.target.value), setError(undefined))} />
						</label>
					)}
					<div className="row">
						<button className="btn btn-primary" type="submit" disabled={!!busy}>
							{busy === "add" ? <><Spinner /> Signing…</> : "Approve"}
						</button>
						<button
							className="btn btn-ghost"
							type="button"
							onClick={() => {
								setAdding(undefined)
								setError(undefined)
							}}
						>
							Cancel
						</button>
					</div>
					<p className="muted small">Check the address: a payment can’t be taken back.{vault.policy ? " Approving also gives your agent its full limit again." : ""}</p>
				</form>
			)}
			{error && (
				<p className="bad-text small" role="alert">
					{error}
				</p>
			)}
			<p className="muted small">Only you see the names. They’re kept in this browser and go to your agent with each order.</p>
		</>
	)
}
