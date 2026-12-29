import { useEffect, useRef } from "react"
import { type Step } from "../lib/bench"
import { isHalfway, needsSetup, plainDetail, plainLabel, plainReason, plainSummary, refusedOnChain } from "../lib/plain"
import { type Bench } from "../lib/useBench"
import { Icon, type IconName } from "./Icon"
import { Morse } from "./Morse"
import { Amounts, Spinner, SeeOnStellar, StatusDot, StatusPill } from "./ui"

/** Who said no: the contract (a failed transaction), the paywall (HTTP 402/409) or the preflight check. */
function blockedBy(s: Step) {
	if (/^HTTP 4/.test(s.detail ?? "")) return "Blocked by paywall"
	return s.txHash ? "Blocked on-chain" : "Blocked before sending"
}

/** What a run will look like, shown until there is a real one. The last step is always the refusal. */
export type ExampleStep = { icon: IconName; label: string }

export function Trace({ bench, empty, example, demoVault }: { bench: Bench; empty: string; example: ExampleStep[]; demoVault: string | null }) {
	const { running, steps, result, title } = bench
	// Anyone can look up the demo vaults, so a visitor can check there what they just saw. A personal vault gets no link.
	const refused = result?.vault === demoVault ? refusedOnChain(steps) : undefined
	const totalMs = steps.reduce((a, s) => a + (s.ms ?? 0), 0)

	// On the first step of a new run, bring the trace into view if it is low on the screen.
	// A run that was already there when this view opened does not move the page.
	const ref = useRef<HTMLDivElement>(null)
	const started = steps.length > 0
	const wasStarted = useRef(started)
	useEffect(() => {
		const el = ref.current
		const isNew = started && !wasStarted.current
		wasStarted.current = started
		if (!isNew || !el || el.getBoundingClientRect().top < window.innerHeight * 0.4) return
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches
		el.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" })
	}, [started])

	// A long run can end below the screen, so bring its result into view as well.
	const resultRef = useRef<HTMLDivElement>(null)
	const lastResult = useRef(result)
	useEffect(() => {
		const isNew = result && result !== lastResult.current
		lastResult.current = result
		if (!isNew) return
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches
		resultRef.current?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" })
	}, [result])

	return (
		<div className={`trace ${started || running ? "" : "is-example"}`} aria-live="polite" ref={ref}>
			<div className="trace-head">
				<span className="trace-title">
					<span className={`trace-led ${running ? "is-live" : ""}`} aria-hidden />
					What happened{title ? <span className="trace-run"> · {title}</span> : ""}
				</span>
				{!started && !running && <span className="chip">Example</span>}
				{steps.length > 0 && (
					<span className="num">
						{running ? "live · " : ""}
						{(totalMs / 1000).toFixed(2)} s
					</span>
				)}
			</div>
			{steps.length === 0 ? (
				running ? (
					<div className="trace-empty"><Spinner /> Starting…</div>
				) : (
					<div className="trace-example">
						<ol>
							{example.map((s, i) => (
								<li key={s.label} className={i === example.length - 1 ? "is-stop" : ""}>
									<Icon name={s.icon} />
									{s.label}
								</li>
							))}
						</ol>
						<p>{empty}</p>
					</div>
				)
			) : (
				<ol className="trace-list">
					{steps.map((s) => (
						<li key={s.id} className={`trace-step step-${s.status}`}>
							<StatusDot status={s.status} />
							<div className="trace-body">
								{s.status === "blocked" && <Morse text="NO" />}
								<div className="trace-label">
									<span><Amounts>{plainLabel(s.label, s.by)}</Amounts></span>
									{s.status === "blocked" && <StatusPill variant="blocked">{blockedBy(s)}</StatusPill>}
									{s.status === "ok" && s.txHash && <StatusPill variant="approved">Approved</StatusPill>}
									{s.status === "running" && <StatusPill variant="pending">Pending</StatusPill>}
								</div>
								{plainReason(s) && (
									<div className="trace-detail">
										<strong className="trace-why">{plainReason(s)?.title}</strong> {plainReason(s)?.text}
									</div>
								)}
								{plainDetail(s) && <div className="trace-detail"><Amounts>{plainDetail(s)!}</Amounts></div>}
							</div>
						</li>
					))}
				</ol>
			)}
			{result && (
				<div ref={resultRef} className={`trace-result ${result.ok ? "ok" : result.inconclusive || isHalfway(result.summary) ? "warn" : "bad"}`}>
					{result.ok ? "✔" : result.inconclusive ? `⚠ Inconclusive: ${result.inconclusive}.` : needsSetup(result.summary) || isHalfway(result.summary) ? "⚠" : "✖"} <Amounts>{plainSummary(result)}</Amounts>
					{refused && <> <SeeOnStellar hash={refused} /></>}
				</div>
			)}
		</div>
	)
}
