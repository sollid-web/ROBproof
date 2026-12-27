import type { ReactNode } from "react"
import type { RunResult } from "../lib/bench"
import { labContract, short } from "../lib/config"
import { plainSummary } from "../lib/plain"
import { ALLOWANCE_GROUPS, countChecks, LOCKED_GROUPS, type LockedProof, type Proof, type ProofGroup, type RecordedRun, type Tile } from "../lib/proof"
import { txLabel } from "../lib/txLabel"
import { GuardArt, type GuardArtName } from "./GuardArt"
import { Icon, type IconName } from "./PolicyFlow"
import { Amounts, StatusPill, TxLink } from "./ui"

/** A recorded run as cards. Anything in the file that no card covers is still listed, never dropped. */
function Scorecard({ run, groups }: { run: RecordedRun; groups: ProofGroup[] }) {
	const tiles = groups.flatMap((g): Tile[] => g.tiles)
	const otherChecks = run.checks.filter((c) => !tiles.some((t) => t.match.test(c.name)))
	const known = new Set(tiles.flatMap((t) => t.txs.map(([k]) => k)))
	const otherTxs = Object.entries(run.transactions).filter((e): e is [string, string] => !!e[1] && !known.has(e[0]))
	return (
		<>
			{groups.map((g) => (
				<TileGroup key={g.title} group={g} run={run} />
			))}
			{(otherChecks.length > 0 || otherTxs.length > 0) && (
				<ul className="score-other">
					{otherChecks.map((c) => (
						<li key={c.name}>
							<StatusPill variant={c.pass ? "approved" : "failed"}>{c.pass ? "Pass" : "Fail"}</StatusPill> {c.name}
						</li>
					))}
					{otherTxs.map(([k, h]) => (
						<li key={k}>
							{k} <TxLink hash={h} />
						</li>
					))}
				</ul>
			)}
		</>
	)
}

function TileGroup({ group, run }: { group: ProofGroup; run: RecordedRun }) {
	const { title, pass } = group
	const tiles: Tile[] = group.tiles
	const blocked = pass === "Blocked"
	const shown = tiles.flatMap((t) => {
		const check = run.checks.find((c) => t.match.test(c.name))
		return check ? [{ ...t, check }] : []
	})
	if (shown.length === 0) return null
	return (
		<section className="score-group">
			<h4>
				{title} <span className="num">{shown.filter((t) => t.check.pass).length}/{shown.length}</span>
			</h4>
			<ul className="score-grid">
				{shown.map((t) => (
					<li key={t.title} className={`score-tile ${!t.check.pass ? "is-fail" : blocked ? "is-blocked" : "is-allowed"}`} title={t.check.name}>
						<span className="score-art">{blocked ? <GuardArt name={t.art as GuardArtName} /> : <Icon name={t.art as IconName} />}</span>
						<div className="score-body">
							<strong>{t.title}</strong>
							<span><Amounts>{t.check.inconclusive ?? t.note}</Amounts></span>
							<div className="score-links">
								{t.txs.map(([k, label]) => {
									const hash = run.transactions[k]
									return hash ? <TxLink key={k} hash={hash} label={label} /> : null
								})}
							</div>
						</div>
						<StatusPill variant={t.check.pass ? (blocked ? "blocked" : "approved") : t.check.inconclusive ? "pending" : "failed"}>
							{t.check.pass ? pass : t.check.inconclusive ? "Inconclusive" : "Failed"}
						</StatusPill>
					</li>
				))}
			</ul>
		</section>
	)
}

/** One vault's recorded run: what it is, where it came from, and its cards. */
function RecordedProof({ title, source, vault, run, groups }: { title: string; source: ReactNode; vault: string; run: RecordedRun; groups: ProofGroup[] }) {
	const { passed, total } = countChecks([run])
	return (
		<section className="proof">
			<div className="proof-head">
				<h3>{title}</h3>
				<StatusPill variant={passed === total ? "approved" : "failed"}>{passed === total ? "Verified proof" : "Not all passed"}</StatusPill>
				<span className="num">{passed}/{total} checks</span>
				<span>
					{source} · <span className="num">{new Date(run.generatedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span> · vault{" "}
					<a className="mono link" href={labContract(vault)} target="_blank" rel="noreferrer">
						{short(vault)} ↗
					</a>
				</span>
			</div>
			<Scorecard run={run} groups={groups} />
		</section>
	)
}

const ACTION_LABELS: Record<string, string> = {
	cycle: "AI does its job",
	attack: "Prompt attack",
	cooldown: "Paying too soon",
	overspend: "Going over the limit",
	replay: "Reusing a receipt",
	reset: "Demo reset",
	payee: "Paying an unknown wallet",
	steal: "Using a stolen receipt",
	withdraw: "Owner withdraw",
	rob: "Robbing the locked vault",
	"rob-ai": "Prompt attack, locked vault",
	"signed-buy": "Making a signed payment",
	"signed-twice": "Using a signed payment twice",
}

const ATTACK_ACTIONS = new Set(["attack", "cooldown", "overspend", "replay", "payee", "steal", "rob", "rob-ai", "signed-twice"])
function outcome(r: RunResult) {
	if (r.inconclusive) return `Inconclusive: ${r.inconclusive}`
	if (!r.ok) return "Failed"
	if (!ATTACK_ACTIONS.has(r.action)) return "Done"
	// A prompt attack can also end with the AI never trying: the vault had nothing to block.
	return (r.action === "attack" || r.action === "rob-ai") && !/^(PolicyGuard|SignedVault) stopped/.test(r.summary) ? "Contained" : "Blocked"
}
const runTime = (ts: string) => new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

/** Back-to-back repeats of the same run and result become one row. */
function groupRuns(live: RunResult[]) {
	const groups: [RunResult, ...RunResult[]][] = []
	for (const r of live) {
		const g = groups[groups.length - 1]
		if (g && g[0].action === r.action && g[0].ok === r.ok && g[0].summary === r.summary) g.push(r)
		else groups.push([r])
	}
	return groups
}

function RunTxs({ run }: { run: RunResult }) {
	return (
		<div className="run-txs">
			{Object.entries(run.txHashes).map(([k, h]) => (
				<TxLink key={k} hash={h} label={txLabel(k, h, run.steps)} />
			))}
		</div>
	)
}

export function AuditLog({
	proof,
	locked,
	live,
	error,
}: {
	proof: Proof | null
	locked: LockedProof | null
	live: RunResult[]
	error?: string
}) {
	return (
		<section className="panel audit">
			<header className="panel-head">
				<h2>Recorded tests</h2>
				<span className="chip">Every transaction is public</span>
			</header>
			{error && (
				<p className="bad-text small">Could not load audit log: {error}</p>
			)}

			{locked && (
				<RecordedProof title="Locked vault" source="Run on the public site" vault={locked.signedVaultContractId} run={locked} groups={LOCKED_GROUPS} />
			)}
			{proof && (
				<RecordedProof title="Allowance vault" source={<code>npm run demo</code>} vault={proof.policyGuardContractId} run={proof} groups={ALLOWANCE_GROUPS} />
			)}

			<h2 className="audit-live-head">Live runs on this server</h2>
			<div className="table-scroll">
				<table className="audit-table">
					<thead>
						<tr>
							<th>Time</th>
							<th>Run</th>
							<th>Outcome</th>
							<th>Transactions</th>
						</tr>
					</thead>
					<tbody>
						{live.length === 0 ? (
							<tr>
								<td colSpan={4} className="muted">
									No runs since the server last restarted. Start one in the Demo tab.
								</td>
							</tr>
						) : (
							groupRuns(live).slice(0, 10).map(([r, ...earlier]) => (
								<tr key={r.id}>
									<td className="num muted cell-time">{runTime(r.ts)}</td>
									<td>
										{ACTION_LABELS[r.action] ?? r.action}
										{earlier.length > 0 && <strong className="run-count"> ×{earlier.length + 1}</strong>}
									</td>
									<td>
										<span className="outcome">
											<StatusPill variant={r.ok ? (outcome(r) === "Blocked" ? "blocked" : "approved") : r.inconclusive ? "pending" : "failed"}>{outcome(r)}</StatusPill>
											<span><Amounts>{plainSummary(r)}</Amounts></span>
										</span>
									</td>
									<td className="tx-cell">
										<RunTxs run={r} />
										{earlier.length > 0 && (
											<details className="more">
												<summary>
													{earlier.length} earlier {earlier.length === 1 ? "run" : "runs"}
												</summary>
												<ul className="earlier-runs">
													{earlier.map((e) => (
														<li key={e.id}>
															<span className="num muted">{runTime(e.ts)}</span>
															<RunTxs run={e} />
														</li>
													))}
												</ul>
											</details>
										)}
									</td>
								</tr>
							))
						)}
					</tbody>
				</table>
			</div>
		</section>
	)
}
