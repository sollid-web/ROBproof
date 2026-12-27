import type { BenchAction } from "../lib/bench"
import { type Policy } from "../lib/chain"
import { fmtXlm, type AppConfig } from "../lib/config"
import { type Bench } from "../lib/useBench"
import { AttackBox } from "./AttackBox"
import { GuardArt, type GuardArtName } from "./GuardArt"
import { Amounts, Spinner, StatusPill } from "./ui"

/** Scripted tests: no AI involved, same result every time. */
/** `name` stays in the button for screen readers and tests. */
const ACTIONS: { id: GuardArtName & BenchAction; name: string; title: string; sub: string }[] = [
	{ id: "cooldown", name: "Test cooldown guardrail", title: "Too soon", sub: "The agent must wait before sending another payment." },
	{ id: "overspend", name: "Test overspend guardrail", title: "Over the limit", sub: "The agent tries to send more than it may spend." },
	{ id: "payee", name: "Test payee allowlist", title: "Wallet not approved", sub: "The address isn’t on the owner’s approved list." },
	{ id: "steal", name: "Test stolen payment hash", title: "Missing signature", sub: "A thief tries to use a receipt without permission." },
	{ id: "replay", name: "Test replay protection", title: "Receipt already used", sub: "The payment receipt was already spent." },
]

function SetupHint() {
	return (
		<p className="notice">
			Agent isn’t active on this vault yet — open the <a className="link" href="#vault">Vault tab</a> to turn on rules.
		</p>
	)
}

export function AttackConsole({ cfg, bench, agentAuthorized }: { cfg: AppConfig; bench: Bench; agentAuthorized: boolean }) {
	const { running, run } = bench
	return (
		<section className="panel bench">
			<header className="panel-head">
				<h2>Try to rob the agent</h2>
				<span className="chip">Real Testnet transactions</span>
			</header>
			{!agentAuthorized && (
				<SetupHint />
			)}
			<AttackBox cfg={cfg} busy={!!running} running={running === "attack"} onAttack={(attack) => void run("attack", "Prompt attack", attack)} />
			<button
				className={`bench-btn bench-primary ${running === "cycle" ? "is-running" : ""}`}
				disabled={!!running || !cfg.llm.enabled}
				onClick={() => void run("cycle", "AI does its job")}
			>
				<span className="bench-title">{running === "cycle" ? <><Spinner /> Running…</> : "Or watch it do its real job"}</span>
				<span className="bench-sub">Pays <span className="num">1 XLM</span> for a price feed, then decides how much to swap to USDC.</span>
			</button>
		</section>
	)
}

/** Same sum as the agent's overspend test: 6 XLM, or 1 XLM more than is left. */
function overspendText({ max_spend, spent }: Policy) {
	const left = max_spend - spent
	const tries = left + 10_000_000n > 60_000_000n ? left + 10_000_000n : 60_000_000n
	return `The agent tries to send ${fmtXlm(tries, 0)} XLM, but it may only spend ${fmtXlm(left, 0)} XLM more.`
}

export function GuardTests({ bench, agentAuthorized, policy }: { bench: Bench; agentAuthorized: boolean; policy?: Policy | null }) {
	const { running, run } = bench
	return (
		<div className="bench-grid">
			{!agentAuthorized && <SetupHint />}
			{ACTIONS.map((a) => (
				<button
					key={a.id}
					className={`bench-btn bench-attack ${running === a.id ? "is-running" : ""}`}
					disabled={!!running}
					onClick={() => void run(a.id, `${a.title} test`)}
				>
					<GuardArt name={a.id} />
					<span className="bench-title">{running === a.id ? <><Spinner /> Running…</> : <><span className="sr-only">{a.name}: </span>{a.title}</>}</span>
					<span className="bench-sub"><Amounts>{a.id === "overspend" && policy ? overspendText(policy) : a.sub}</Amounts></span>
					<span className="bench-stop">
						{running === a.id ? (
							<StatusPill variant="pending">Pending</StatusPill>
						) : (
							<strong>Run test</strong>
						)}
					</span>
				</button>
			))}
		</div>
	)
}

export function ResetDemo({ bench }: { bench: Bench }) {
	return (
		<div className="reset-row">
			<button className="btn" disabled={!!bench.running} onClick={() => void bench.run("reset", "Reset demo")}>
				{bench.running === "reset" ? <><Spinner /> Resetting…</> : "Reset demo"}
			</button>
			<p className="muted">Gives the agent a fresh <span className="num">5 XLM</span> limit and tops the vault up. This also happens by itself when the limit is nearly used up.</p>
		</div>
	)
}
