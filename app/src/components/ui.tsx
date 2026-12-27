import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { explorerTx, short } from "../lib/config"
import type { StepStatus } from "../lib/bench"

// ------------------------------------------------------------------ polling
export function usePoll<T>(fn: (() => Promise<T>) | null, intervalMs: number, deps: unknown[]) {
	const [data, setData] = useState<T>()
	const [error, setError] = useState<string>()
	const [loading, setLoading] = useState(false)
	const fnRef = useRef(fn)
	fnRef.current = fn
	const refresh = useCallback(async () => {
		const f = fnRef.current
		if (!f) return
		setLoading(true)
		try {
			setData(await f())
			setError(undefined)
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e))
		} finally {
			setLoading(false)
		}
	}, [])
	useEffect(() => {
		if (!fn) return
		void refresh()
		const id = setInterval(() => void refresh(), intervalMs)
		return () => clearInterval(id)
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [intervalMs, refresh, ...deps])
	return { data, error, loading, refresh }
}

export function useNow(tickMs = 100) {
	const [now, setNow] = useState(Date.now())
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), tickMs)
		return () => clearInterval(id)
	}, [tickMs])
	return now
}

// ------------------------------------------------------------------ toasts
type Toast = { id: number; kind: "ok" | "error" | "info"; title: string; detail?: string }
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {})
export const useToast = () => use(ToastCtx)

export function ToastProvider({ children }: { children: ReactNode }) {
	const [toasts, setToasts] = useState<Toast[]>([])
	const push = useCallback((t: Omit<Toast, "id">) => {
		const id = Date.now() + Math.random()
		setToasts((xs) => [...xs, { ...t, id }])
		setTimeout(() => setToasts((xs) => xs.filter((x) => x.id !== id)), t.kind === "error" ? 9000 : 7000)
	}, [])
	return (
		<ToastCtx value={push}>
			{children}
			<div className="toasts" role="status" aria-live="polite">
				{toasts.map((t) => (
					<div key={t.id} className={`toast toast-${t.kind}`}>
						<div className="toast-title">
							<StatusDot status={t.kind === "ok" ? "ok" : t.kind === "error" ? "fail" : "info"} />
							{t.title}
						</div>
						{t.detail && <div className="toast-detail">{t.detail}</div>}
						<button className="toast-close" aria-label="Dismiss" onClick={() => setToasts((xs) => xs.filter((x) => x.id !== t.id))}>
							×
						</button>
					</div>
				))}
			</div>
		</ToastCtx>
	)
}

// ------------------------------------------------------------------ atoms
/** The app's one link to the public explorer: the refused payment of an attack the visitor just ran on a demo vault. */
export function SeeOnStellar({ hash }: { hash: string }) {
	return (
		<a className="link" href={explorerTx(hash)} target="_blank" rel="noreferrer">
			See it on Stellar ↗
		</a>
	)
}

const AMOUNT = /(\$\d[\d.,]*\d|[+−-]?\d[\d.,]*(?:\s(?:XLM|USDC|ms|s)\b|%))/
/** Sets the exact values in a sentence ("Paid 1 XLM") in the mono face. */
export function Amounts({ children }: { children: string }) {
	return children.split(AMOUNT).map((part, i) => (i % 2 ? <span key={i} className="num">{part}</span> : part))
}

/** A wallet or account the reader has to recognise: their own, or one that gets paid. Vaults are named in words instead. */
export function Account({ value, you }: { value: string; you?: boolean }) {
	return (
		<span className="mono" title={value}>
			{short(value, 5)}
			{you && <span className="you">you</span>}
		</span>
	)
}

/** An owner needs their vault's address for their own agent, so it can be copied without being on show. */
export function CopyVaultAddress({ vaultId }: { vaultId: string }) {
	const toast = useToast()
	return (
		<button
			className="btn btn-ghost small"
			type="button"
			onClick={() =>
				void navigator.clipboard.writeText(vaultId).then(
					() => toast({ kind: "ok", title: "Vault address copied" }),
					() => toast({ kind: "error", title: "The address wasn’t copied", detail: "Your browser didn’t allow it. Allow copying for this site, then try again." }),
				)
			}
		>
			Copy vault address
		</button>
	)
}

export function StatusDot({ status }: { status: StepStatus | "idle" }) {
	return <span className={`dot dot-${status}`} aria-hidden />
}

/** Decorative: the button or label next to it says what is happening. */
export function Spinner() {
	return <span className="spinner" aria-hidden />
}

export type PillVariant = "approved" | "blocked" | "failed" | "pending" | "neutral"
export function StatusPill({ variant, children }: { variant: PillVariant; children: ReactNode }) {
	return <span className={`status-pill status-pill-${variant}`}>{children}</span>
}

export function Countdown({ lastMs, cooldownMs }: { lastMs: bigint; cooldownMs: bigint }) {
	const now = useNow()
	if (lastMs === 0n) return <span className="ready">READY<span className="ready-note"> · never used</span></span>
	const readyAt = Number(lastMs) + Number(cooldownMs)
	const left = readyAt - now
	const pct = Math.min(100, Math.max(0, 100 - (left / Math.max(1, Number(cooldownMs))) * 100))
	return left <= 0 ? (
		<span className="ready">READY</span>
	) : (
		<span className="countdown">
			<span className="num">{(left / 1000).toFixed(1)} s</span>
			<span className="bar">
				<span style={{ width: `${pct}%` }} />
			</span>
		</span>
	)
}
