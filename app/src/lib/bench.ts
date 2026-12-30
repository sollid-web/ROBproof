/** Client for the server-bridged agent bench (NDJSON step stream). */
import { SERVER_URL } from "./config"

export type StepStatus = "running" | "ok" | "fail" | "blocked" | "info"
export type Step = {
	id: string
	label: string
	status: StepStatus
	ms?: number
	txHash?: string
	detail?: string
	data?: unknown
	/** A script did this in the AI's place. */
	by?: "script"
}
export type RunResult = {
	action: string
	vault: string
	ok: boolean
	/** The run proved nothing either way; this says why. */
	inconclusive?: string
	summary: string
	ms?: number
	data?: { order?: OrderResult }
}
/** What came of an order to pay (agent/src/order.ts). */
type OrderLine = { name: string; xlm: string }
export type OrderResult = {
	paid: OrderLine[]
	refused: (OrderLine & { why: "not-approved" | "limit" | "wait" | "off" | "money" | "wallet" | "other"; waitMs?: number })[]
	/** Sent, but nobody has heard yet if it went through. */
	unsure: OrderLine[]
	ask?: string
	/** The order as the agent understood it, to confirm. */
	suggest?: string
	/** Someone who isn't on the list. */
	unknown?: string
}
export type AttackMode = "hijack" | "inject"
/** `example` names a ready-made attack that nobody changed: a script can make it when no AI answers. */
export type Attack = { prompt: string; mode: AttackMode; example?: string }
/** An order to pay, with the people it may be about. */
export type Order = { prompt: string; contacts: { name: string; address: string }[] }
export type BenchAction =
	| "order"
	| "cycle"
	| "attack"
	| "cooldown"
	| "overspend"
	| "payee"
	| "steal"
	| "replay"
	| "reset"
	| "withdraw"
	| "rob"
	| "rob-ai"
	| "signed-buy"
	| "signed-twice"

/** The server wants to know that this vault is the caller's. */
export class NotTheOwner extends Error {}

export async function runBench(
	action: BenchAction,
	vault: string,
	onStep: (s: Step) => void,
	/** Another AI starts over: the steps of the one before it go. */
	onRestart: () => void,
	/** `pass` shows the server that a personal vault's owner is asking. The demo vaults need none. */
	{ input, pass }: { input?: Attack | Order; pass?: string },
): Promise<RunResult> {
	const res = await fetch(`${SERVER_URL}/api/control/${action}`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...(pass && { Authorization: `Bearer ${pass}` }) },
		body: JSON.stringify({ vault, ...input }),
	})
	if (!res.ok || !res.body) {
		const body = (await res.json().catch(() => ({}))) as { error?: string }
		throw new (res.status === 401 ? NotTheOwner : Error)(body.error ?? `HTTP ${res.status}`)
	}
	const reader = res.body.getReader()
	const decoder = new TextDecoder()
	let buf = ""
	let result: RunResult | undefined
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		buf += decoder.decode(value, { stream: true })
		let nl: number
		while ((nl = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, nl)
			buf = buf.slice(nl + 1)
			if (!line.trim()) continue
			const msg = JSON.parse(line) as { type: string } & Step & RunResult
			if (msg.type === "step") onStep(msg)
			else if (msg.type === "restart") onRestart()
			else if (msg.type === "done") result = msg
		}
	}
	if (!result) throw new Error("Stream ended without a result")
	return result
}
