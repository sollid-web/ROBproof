import  { type VaultState } from "../lib/chain"

/** The owner's path, in order. `target` is the control each step needs. */
const STEPS = [
	{ name: "Connect", title: "Connect to get started", text: "Use your Stellar wallet, or a passkey if you’d rather approve with your screen lock. This makes you an owner.", target: "step-connect" },
	{ name: "Create a vault", title: "Create your own vault", text: "You are looking at a vault you don’t own. Create yours and only you can change its rules.", target: "step-create" },
	{ name: "Add money", title: "Add money to your vault", text: "The agent can only spend what is in here. It’s test money, so it costs you nothing.", target: "step-fund" },
	{ name: "Set the rules", title: "Turn on rules for the agent", text: "Until you do, the agent can’t spend anything. Choose a limit and a wait, then sign.", target: "policy-spend" },
	{ name: "Pay someone", title: "Your agent is ready", text: "Tell it who to pay. It can pay only the people and shops you approved.", target: null },
] as const

/** One instruction at a time, worked out from the live vault. */
export function NextStep({ address, state, ownAgent }: { address?: string; state?: VaultState; ownAgent?: boolean }) {
	if (address && !state) return null
	const now = !address || !state ? 0 : state.owner !== address ? 1 : state.xlm === 0n ? 2 : !state.policy ? 3 : 4
	const step = STEPS[now]
	// The Demo and Guards tabs run the demo agent, which has no part in a vault run by the owner's own.
	const testOwn = ownAgent && !step.target
	return (
		<section className={`next-step ${step.target ? "" : "is-done"}`} aria-label="What to do next">
			<ol>
				{STEPS.map((s, i) => (
					<li key={s.name} className={i < now ? "is-past" : ""} aria-current={i === now ? "step" : undefined}>
						<span className="try-num" aria-hidden>{i < now ? "✓" : i + 1}</span>
						{s.name}
						{i < now && <span className="sr-only"> (done)</span>}
					</li>
				))}
			</ol>
			<div className="next-step-now">
				<div aria-live="polite">
					<h2>{step.title}</h2>
					<p>
						{testOwn ? "Everything is set up. Now run your agent on your computer and see what your rules allow." : step.text}{" "}
						<a className="link" href={testOwn ? "/guide/#own-agent" : "/guide/#own"}>Read the guide</a>
					</p>
				</div>
				{step.target ? (
					<button className="btn btn-primary" type="button" onClick={() => showControl(step.target)}>
						Show me where →
					</button>
				) : testOwn ? null : (
					<div className="row">
						<a className="btn btn-primary" href="#pay">
							Pay someone →
						</a>
						<a className="btn" href="#guards">
							Try to attack it
						</a>
					</div>
				)}
			</div>
		</section>
	)
}

function showControl(id: string) {
	const el = document.getElementById(id)
	el?.scrollIntoView({ block: "center" })
	el?.focus({ preventScroll: true })
}
