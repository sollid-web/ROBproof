import { useRef, useState } from "react"
import { useToast } from "../components/ui"
import { NotTheOwner, runBench, type Attack, type BenchAction, type Order, type RunResult, type Step } from "./bench"
import { explainFailure } from "./failure"
import { plainSummary } from "./plain"
import { type Connection } from "./useConnect"

const APPROVE = { id: "owner", label: "Approve that this vault is yours. It moves no money, and you’re asked once per visit" }

/** One agent run at a time, shared by every view: start it in one tab, follow it in another. */
export function useBench({
	vaultId,
	ownerPass,
	traceVisible,
	onFinished,
}: {
	vaultId: string
	/** For a personal vault: the server runs the agent there only for its owner. */
	ownerPass?: Connection["ownerPass"]
	traceVisible: boolean
	onFinished: () => void
}) {
	const toast = useToast()
	const [running, setRunning] = useState<BenchAction | null>(null)
	const [steps, setSteps] = useState<Step[]>([])
	const [result, setResult] = useState<RunResult | null>(null)
	const [title, setTitle] = useState("")
	const traceVisibleRef = useRef(traceVisible)
	traceVisibleRef.current = traceVisible

	async function run(action: BenchAction, label: string, input?: Attack | Order) {
		setRunning(action)
		setSteps([])
		setResult(null)
		setTitle(label)
		// A step that changes keeps its place in the list.
		const show = (s: Step) => setSteps((prev) => (prev.some((p) => p.id === s.id) ? prev.map((p) => (p.id === s.id ? s : p)) : [...prev, s]))
		const start = async (renew: boolean) => {
			let asked = false
			const pass = await ownerPass?.(() => {
				asked = true
				show({ ...APPROVE, status: "running" })
			}, renew)
			if (asked) show({ ...APPROVE, status: "ok" })
			const restart = () => setSteps((prev) => prev.filter((s) => !/^(llm|tool)-/.test(s.id)))
			return runBench(action, vaultId, show, restart, { input, pass })
		}
		try {
			// The server forgets its passes when it restarts, so ask the owner again, once.
			const r = await start(false).catch((e: unknown) => {
				if (ownerPass && e instanceof NotTheOwner) return start(true)
				throw e
			})
			setResult(r)
			onFinished()
			// The trace already ends with this summary; do not cover it with a toast.
			if (!traceVisibleRef.current) toast({ kind: r.ok ? "ok" : r.inconclusive ? "info" : "error", title: r.inconclusive ? `Inconclusive: ${r.inconclusive}` : plainSummary(r) })
		} catch (e) {
			setSteps((prev) => prev.filter((s) => s.status !== "running"))
			const f = explainFailure(e, e instanceof Error ? e.message : String(e))
			toast(f.cancelled ? { kind: "info", title: "Nothing was run", detail: "You didn’t approve that this vault is yours." } : { kind: "error", title: `${label} failed`, detail: f.text })
		} finally {
			setRunning(null)
		}
	}

	return { running, steps, result, title, run }
}
export type Bench = ReturnType<typeof useBench>
