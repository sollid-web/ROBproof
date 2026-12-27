import { useState } from "react"
import { checkAgent } from "../lib/agents"
import { type AppConfig } from "../lib/config"
import { type AgentChoice } from "../lib/useAgent"
import { CopyVaultAddress, Spinner } from "./ui"
import "../owner-choices.css"

const GUIDE = "https://github.com/sollid-web/ROBproof/blob/main/docs/own-agent.md"

/** The owner picks whose rules they are setting: RobProof's agent's, or their own agent's. */
export function AgentChooser({
	cfg,
	vaultId,
	owner,
	agent,
	demoActive,
	busy,
	onTurnOffDemo,
}: {
	cfg: AppConfig
	vaultId: string
	owner: string | undefined
	agent: AgentChoice
	/** RobProof's agent has rules on this vault, so it can spend too. */
	demoActive: boolean
	busy: string | null
	onTurnOffDemo: () => void
}) {
	const [asking, setAsking] = useState(false)
	const [value, setValue] = useState("")
	const [error, setError] = useState<string>()
	const own = agent.own || asking

	return (
		<fieldset className="agent-choice">
			<legend>Choose this vault’s agent</legend>
			<label>
				<input
					type="radio"
					name="agent"
					checked={!own}
					disabled={agent.own && agent.policy === undefined}
					onChange={() => {
						// Switching hides the other agent, so it must not be left able to spend.
						if (agent.own && agent.policy) return setError("Your own agent can still spend from this vault. Press Turn off agent first, then switch.")
						setAsking(false)
						setError(undefined)
						agent.pick(cfg.agent)
					}}
				/>
				<span>
					<strong>RobProof agent</strong>
					<span className="muted small">Ready to use. Nothing to install</span>
				</span>
			</label>
			<label>
				<input type="radio" name="agent" checked={own} onChange={() => setAsking(true)} />
				<span>
					<strong>My own agent</strong>
					<span className="muted small">Runs on your computer, with its own key</span>
				</span>
			</label>

			{own && !agent.own && (
				<form
					className="payees-add"
					onSubmit={(e) => {
						e.preventDefault()
						const r = checkAgent(value, owner)
						if ("error" in r) return setError(r.error)
						agent.pick(r.address)
						setAsking(false)
						setValue("")
						setError(undefined)
					}}
				>
					<input
						aria-label="Your agent’s address"
						aria-invalid={!!error}
						placeholder="G… your agent’s public address"
						autoComplete="off"
						spellCheck={false}
						value={value}
						onChange={(e) => {
							setValue(e.target.value)
							setError(undefined)
						}}
					/>
					<button className="btn small" type="submit" disabled={!value.trim()}>
						Use this agent
					</button>
				</form>
			)}
			{error && (
				<p className="bad-text small" role="alert">
					{error}
				</p>
			)}
			{own && (
				<details className="more" open={!agent.own}>
					<summary>How to run your own agent</summary>
					<p className="small muted">
						In the project folder on your computer, <code>create</code> makes the agent’s key there and prints the address to paste here. The key never
						leaves your computer. The other commands need your vault’s address. <a className="link" href={GUIDE} target="_blank" rel="noreferrer">Full steps ↗</a>
					</p>
					<pre>
						{`npm run own-agent -- create\nnpm run own-agent -- status --vault <your vault>\nnpm run own-agent -- pay <approved wallet> 1 --vault <your vault>`}
					</pre>
					<CopyVaultAddress vaultId={vaultId} />
				</details>
			)}
			{agent.own && demoActive && (
				<div className="notice">
					<p>
						The RobProof agent still has its own limit on this vault, so both agents can spend.
					</p>
					<button type="button" className="btn small" disabled={!!busy} onClick={onTurnOffDemo}>
						{busy === "revoke" ? <><Spinner /> Signing…</> : "Turn off RobProof agent"}
					</button>
				</div>
			)}
		</fieldset>
	)
}
