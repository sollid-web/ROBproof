import { useState, type ReactNode } from "react"
import { type Chain, type VaultState } from "../lib/chain"
import { fmtXlm, type AppConfig } from "../lib/config"
import { explainFailure } from "../lib/failure"
import  { type OwnerMethod } from "../lib/owner"
import { type AgentChoice } from "../lib/useAgent"
import  { type Connection } from "../lib/useConnect"
import { AgentChooser } from "./AgentChooser"
import { ConnectOptions } from "./ConnectOptions"
import { PolicyCard } from "./PolicyCard"

// Wallet + passkey kits are heavy; load them only when the owner deck needs them.
const owner = () => import("../lib/owner")
import { Addr, Spinner, StatusPill, usePoll, useToast } from "./ui"

/** Titles for an action that did not go through. */
const FAILED: Record<string, string> = {
	deploy: "Your vault wasn’t created",
	fund: "Deposit didn’t go through",
	withdraw: "Withdrawal didn’t go through",
	set_policy: "Limits weren’t saved",
	revoke: "The agent wasn’t turned off",
	friendbot: "No test money was added",
}

type Props = {
	cfg: AppConfig
	chain: Chain
	vaultId: string
	/** The vault, with the rules of the agent being managed. */
	state?: VaultState
	agent: AgentChoice
	demoAgentActive: boolean
	connection: Connection
	setVault: (id: string) => void
	refresh: () => void
}

export function OwnerDeck({ cfg, chain, vaultId, state, agent, demoAgentActive, connection, setVault, refresh }: Props) {
	const { session, connecting, connect, disconnect } = connection
	const toast = useToast()
	const [busy, setBusy] = useState<string | null>(null)
	const [fundAmt, setFundAmt] = useState("10")
	const [withdrawAmt, setWithdrawAmt] = useState("1")
	const [withdrawToken, setWithdrawToken] = useState<"xlm" | "usdc">("xlm")

	const balance = usePoll(session ? () => chain.accountXlm(session.address) : null, 10_000, [session?.address])

	async function act<T>(key: string, title: string, fn: () => Promise<T>, txOf?: (r: T) => string | undefined) {
		setBusy(key)
		try {
			const r = await fn()
			toast({ kind: "ok", title, txHash: txOf?.(r) })
			refresh()
			void balance.refresh()
			return r
		} catch (e) {
			const f = explainFailure(e, "Something went wrong. Check the vault’s balance and limits above before you try again.")
			toast(f.cancelled ? { kind: "info", title: "Cancelled", detail: "You didn’t approve it, so nothing was sent." } : { kind: "error", title: FAILED[key] ?? "That didn’t work", detail: f.text })
		} finally {
			setBusy(null)
		}
	}

	const isOwner = !!session && !!state && session.address === state.owner
	const isDemo = vaultId === cfg.demoVault
	const invoke = (m: OwnerMethod, args: Record<string, unknown>, title: string) =>
		act(m, title, () => session!.invoke(vaultId, m, args), (h) => h)

	const fundStroops = toStroops(fundAmt)
	const withdrawStroops = toStroops(withdrawAmt)

	return (
		<section className="panel panel-secondary">
			<header className="panel-head">
				<h2>Owner control deck</h2>
				<StatusPill variant={connecting ? "pending" : session ? "approved" : "neutral"}>{connecting ? "Connecting" : session ? session.label : "Not connected"}</StatusPill>
			</header>

			{!session ? (
				<div id="step-connect" tabIndex={-1}>
					<ConnectOptions connecting={connecting} onPick={(kind) => void connect(kind)} />
				</div>
			) : (
				<>
					<div className="identity">
						<div>
							<div className="muted small">{session.kind === "passkey" ? "Smart account" : "Account"}</div>
							<Addr value={session.address} you={isOwner} />
						</div>
						<div>
							<div className="muted small">Balance</div>
							<span className="num">{balance.data === undefined ? "…" : balance.data === null ? "unfunded" : `${fmtXlm(balance.data)} XLM`}</span>
						</div>
						<div className="row">
							{session.kind === "wallet" && (
								<button
									className="btn btn-ghost"
									disabled={!!busy}
									onClick={() => act("friendbot", "Funded with 10 000 testnet XLM by Friendbot", async () => (await owner()).friendbot(session.address))}
								>
									{busy === "friendbot" ? <><Spinner /> Funding…</> : "Friendbot"}
								</button>
							)}
							<button
								className="btn btn-ghost"
								onClick={disconnect}
							>
								Disconnect
							</button>
						</div>
					</div>

					{isOwner ? (
						<div className="owner-groups">
							<Group title="Agent’s rules" hint="How much the AI agent may spend, how often, and who it may pay.">
								<AgentChooser
									key={vaultId}
									cfg={cfg}
									vaultId={vaultId}
									owner={state?.owner}
									agent={agent}
									demoActive={demoAgentActive}
									busy={busy}
									onTurnOffDemo={() => void invoke("revoke", { agent: cfg.agent }, "OrbitGuard agent turned off")}
								/>
								<PolicyCard
									// A fresh form per agent, and again once that agent's rules have loaded.
									key={`${agent.id}:${agent.own && agent.policy === undefined}`}
									cfg={cfg}
									vaultId={vaultId}
									agent={agent.id}
									policy={agent.own ? agent.policy : state?.policy}
									busy={busy}
									signer={session.kind === "passkey" ? "your passkey (fees paid by OrbitGuard)" : "your wallet"}
									onSave={(limits) => void invoke("set_policy", { agent: agent.id, ...limits }, "Rules saved. The agent has a fresh limit")}
								/>
							</Group>
							<div className="col">
								<Group title="Your money" hint="Move money into the vault, or take it back at any time.">
									<div className="fund-row">
										<label>
											<span>Fund vault (XLM)</span>
											<input id="step-fund" inputMode="decimal" value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} />
										</label>
										<button
											className="btn"
											disabled={!!busy || !fundStroops}
											onClick={() => act("fund", `Deposited ${fundAmt} XLM into the vault`, () => session.fund(vaultId, fundStroops / 1e7), (h) => h)}
										>
											{busy === "fund" ? <><Spinner /> Signing…</> : "Deposit"}
										</button>
									</div>
									<div className="fund-row">
										<label>
											<span>Withdraw to your account</span>
											<input inputMode="decimal" value={withdrawAmt} onChange={(e) => setWithdrawAmt(e.target.value)} />
										</label>
										<select aria-label="Token" value={withdrawToken} onChange={(e) => setWithdrawToken(e.target.value as "xlm" | "usdc")}>
											<option value="xlm">XLM</option>
											<option value="usdc">USDC</option>
										</select>
										<button
											className="btn"
											disabled={!!busy || !withdrawStroops}
											onClick={() =>
												void invoke(
													"withdraw",
													{
														token: withdrawToken === "usdc" ? cfg.quoteToken : cfg.token,
														to: session.address,
														amount: BigInt(withdrawStroops),
													},
													`Withdrew ${withdrawAmt} ${withdrawToken.toUpperCase()} from the vault`,
												)
											}
										>
											{busy === "withdraw" ? <><Spinner /> Signing…</> : "Withdraw"}
										</button>
									</div>
								</Group>
								<Group title="Emergency stop" hint="The agent can’t spend anything until you save rules again. Your money stays in the vault.">
									<button
										className="btn"
										type="button"
										disabled={!!busy || !state?.policy}
										title={state?.policy ? "Stop the agent from spending" : "The agent isn’t active"}
										onClick={() => void invoke("revoke", { agent: agent.id }, "Agent turned off")}
									>
										{busy === "revoke" ? <><Spinner /> Signing…</> : "Turn off agent"}
									</button>
								</Group>
							</div>
						</div>
					) : (
						<div className="notice">
							<p>
								{isDemo ? (
									<>
										The shared demo vault is owned by the server's demo key <Addr value={cfg.demoOwner} />. Create your own
										vault and you become its owner: only you can change its rules.
									</>
								) : (
									<>
										This vault is owned by {state ? <Addr value={state.owner} /> : "…"}, not by your connected account.
									</>
								)}
							</p>
							<div className="row">
								<button
									id="step-create"
									className="btn btn-primary"
									disabled={!!busy}
									onClick={() =>
										act(
											"deploy",
											"Your vault is live",
											async () => {
												const r = await (await owner()).deployVault(session.address)
												setVault(r.contractId)
												return r
											},
											(r) => r.txHash,
										)
									}
								>
									{busy === "deploy" ? <><Spinner /> Creating…</> : "Create my own vault"}
								</button>
								{!isDemo && (
									<button className="btn btn-ghost" onClick={() => setVault(cfg.demoVault)}>
										Back to demo vault
									</button>
								)}
							</div>
						</div>
					)}
				</>
			)}
		</section>
	)
}

function Group({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
	return (
		<section className="owner-group" aria-label={title}>
			<h3>{title}</h3>
			<p className="muted">{hint}</p>
			{children}
		</section>
	)
}

/** The typed amount in stroops, or 0 when it is not an amount that can be sent. */
function toStroops(typed: string): number {
	const n = Math.round(Number(typed) * 1e7)
	return Number.isSafeInteger(n) && n > 0 ? n : 0
}
