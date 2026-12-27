import { StatusPill } from "./ui"
import "../first-page.css"

const EVERYDAY = [
	{ amount: "1 XLM", what: "to the shop you approved", paid: true },
	{ amount: "1 XLM", what: "to a wallet you never approved", paid: false },
	{ amount: "6 XLM", what: "when the limit is 5", paid: false },
]

/** What the product is for, before anything about attacks. The amounts are the demo vault's own rules. */
export function EverydayExample() {
	return (
		<section className="everyday" aria-labelledby="everyday-title">
			<h2 id="everyday-title">An everyday example</h2>
			<p>
				Your agent buys price reports from one shop. You give it a <span className="num">5 XLM</span> limit and approve only that shop.
			</p>
			<ul>
				{EVERYDAY.map((e) => (
					<li key={e.what}>
						<span>
							<strong className="num">{e.amount}</strong> {e.what}
						</span>
						<StatusPill variant={e.paid ? "approved" : "blocked"}>{e.paid ? "Paid" : "Refused"}</StatusPill>
					</li>
				))}
			</ul>
			<p className="muted small">You don’t have to approve each report, and a refused payment moves no money.</p>
		</section>
	)
}

type Way = { title: string; promise: string; facts: [string, string][]; href: string; action: string }
const ALLOWANCE: Way = {
	title: "Allowance vault",
	promise: "The agent pays by itself, inside your limits.",
	facts: [
		["Best for", "Small payments that come often, like price reports"],
		["You set", "A spending limit, a wait between payments and the wallets it may pay"],
		["If it’s tricked", "It can still spend what is left of the limit, but only on wallets you approved or on swaps that stay in your vault"],
	],
	href: "#vault",
	action: "Set the limits",
}
const LOCKED: Way = {
	title: "Locked vault",
	promise: "You sign each payment first. The agent can only make the ones you signed.",
	facts: [
		["Best for", "Bigger or one-off payments, like a supplier’s bill"],
		["You set", "The wallet, the exact amount, what it’s for and how long it stays open"],
		["If it’s tricked", "It can make a payment you already signed, perhaps at a bad moment, and no other"],
	],
	href: "#locked",
	action: "See the locked vault",
}

/** One product, two modes, and when to pick each. The second shows only when the server has a locked vault. */
export function WaysToPay({ locked }: { locked: boolean }) {
	return (
		<section className="first-section" aria-labelledby="ways-title">
			<div className="first-head">
				<h2 id="ways-title">{locked ? "Two ways to let it pay" : "How you let it pay"}</h2>
				{locked && <p>A limit saves you from approving every small payment. A signature is for payments you want to decide yourself. You can use both.</p>}
			</div>
			<div className="ways">
				{(locked ? [ALLOWANCE, LOCKED] : [ALLOWANCE]).map((w) => (
					<article key={w.title} className="way">
						<h3>{w.title}</h3>
						<p className="way-promise">{w.promise}</p>
						<dl>
							{w.facts.map(([name, text]) => (
								<div key={name}>
									<dt>{name}</dt>
									<dd>{text}</dd>
								</div>
							))}
						</dl>
						<a className="btn" href={w.href}>
							{w.action}
						</a>
					</article>
				))}
			</div>
		</section>
	)
}

/** The owner's whole path, from an account to the money back in it. */
export function OwnerJourney({ locked }: { locked: boolean }) {
	const steps = [
		["Connect", "Use your Stellar wallet. A passkey works too, if you’d rather approve with your device’s screen lock."],
		["Add money", "Create a vault and deposit. Only you can change its rules or withdraw from it."],
		["Set the rules", `Choose the limit, the wait and the approved wallets${locked ? ", or sign each payment in a locked vault" : ""}.`],
		["Let it work", "The Vault page shows what the agent can still spend and when it can pay next."],
		["Take it back", "Turn off the agent whenever you like, and withdraw the money to your account."],
	] as const
	return (
		<section className="first-section" aria-labelledby="journey-title">
			<div className="first-head">
				<h2 id="journey-title">From your account and back</h2>
				<p>
					Your own vault takes about five minutes. The <a className="link" href="/guide/#own">user guide</a> covers each step.
				</p>
			</div>
			<ol className="journey">
				{steps.map(([title, text], i) => (
					<li key={title}>
						<span className="journey-num num" aria-hidden>
							{i + 1}
						</span>
						<strong>{title}</strong>
						<span>{text}</span>
					</li>
				))}
			</ol>
		</section>
	)
}

/** The attack demo is the evidence for everything above it. */
export function ProofIntro({ state, own }: { state: "loading" | "armed" | "unarmed"; own: boolean }) {
	const text = state === "armed" ? "Vault rules are on" : state === "unarmed" ? "Agent isn’t active on this vault yet" : "Reading vault from Testnet…"
	return (
		<div className="first-head">
			<span className={`armed-pill armed-${state}`}>
				<span className="armed-dot" aria-hidden />
				{text}
			</span>
			<h2>Don’t take our word for it. Try to rob it.</h2>
			<p>
				This AI agent can spend from {own ? "your vault" : "a demo vault of test money"}. Tell it to steal everything: the vault’s own rules stop it, even when the AI obeys you.
				{own ? " You’ll approve once that the vault is yours." : " No wallet needed."}
			</p>
		</div>
	)
}
