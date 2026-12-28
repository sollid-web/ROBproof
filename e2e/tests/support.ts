import { Address, nativeToScVal, scValToNative, SorobanDataBuilder, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk"
import { expect, type Page } from "@playwright/test"
import { readFileSync } from "node:fs"

/** The server, Stellar RPC and wallet are stubbed: these tests cover the UI only. */
export const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM"
export const OWN_VAULT = "CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL"
export const THIEF = "GDLTXZBHPNJJFSOOA2WKN3KQTVE7ULKKY4RNWDTWQA4M3PJJQJ7TAHZV"
export const OWNER = "GCMCTO3O54IESJ3JMZ3YA4RTKBDOFIKULDIRAP67QGN44A7KAWLNJ5AI"
export const LOCKED = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F"
export const SHOP = "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B"
/** The first page opens on what RobProof is for. */
export const FIRST_HEADING = "Give your AI agent a budget, not your wallet."
export const TX = "ab".repeat(32)
const PASSPHRASE = "Test SDF Network ; September 2015"
export const config = (llmEnabled: boolean, signed = false) => ({
	network: "testnet",
	rpcUrl: "https://rpc.test/",
	networkPassphrase: PASSPHRASE,
	demoVault: VAULT,
	agent: "GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7",
	merchant: "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B",
	attacker: THIEF,
	llm: { enabled: llmEnabled, model: "test-model", maxPromptChars: 1000 },
	relayer: THIEF,
	priceStroops: "10000000",
	policyGuardWasmHash: "00",
	signed: signed ? { wasmHash: "01", demoVault: LOCKED } : null,
	token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
	quoteToken: "CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F",
	smartAccount: { accountWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1", webauthnVerifierAddress: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F" },
})

export async function open(page: Page, llmEnabled = true) {
	await page.route(/rpc\.test|fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.fulfill({ json: config(llmEnabled) }))
	await page.goto("/")
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(FIRST_HEADING)
}

// ------------------------------------------------------------------ fake chain
/** A real Testnet `getLatestLedger` reply with its transactions removed. */
const LEDGER: unknown = JSON.parse(readFileSync(new URL("./ledger.json", import.meta.url), "utf8"))
export const xlm = (n: number) => BigInt(n * 1e7)
export const POLICY = { max_spend: xlm(5), cooldown_ms: 10_000n, spent: 0n, last_payment_ms: 0n, last_swap_ms: 0n, payees: [SHOP] }
/** What the fake Testnet answers. Tests change it to put the vault in another state. */
export type FakeChain = {
	owner: string
	/** Owners of single vaults, by address. */
	owners?: Record<string, string>
	policy: typeof POLICY | null
	/** Rules of agents other than the demo one, by address. */
	others?: Record<string, typeof POLICY>
	/** Milliseconds the network takes to read an agent's rules. */
	slow?: number
	xlm: bigint
	usdc: bigint
	down?: boolean
	/** Every read the page made, as "function address": a balance names whose it is. */
	reads?: string[]
	/** Allowance vaults the server finds for the connected owner, newest first. "down" when it can't look. */
	mine?: string[] | "down"
	/** Switches the Locked tab on. */
	locked?: { owner: string; payments: ReturnType<typeof signedPayment>[] }
	/** Locked vaults the server finds for the connected owner, newest first. "down" when it can't look. */
	found?: string[] | "down"
}
/** Signed payments with the contract's number types: the page compares `uses_left` with a plain 0. */
export const paymentsVal = (all: object[]) => {
	const type = { id: ["symbol", "u64"], amount: ["symbol", "i128"], uses_left: ["symbol", "u32"], expires_at: ["symbol", "u64"], every_s: ["symbol", "u64"], last_paid: ["symbol", "u64"] }
	return xdr.ScVal.scvVec(all.map((p) => nativeToScVal(p, { type })))
}
/** One payment on the locked vault, as the contract returns it. */
export const signedPayment = (id: bigint, change: object = {}) => ({
	id,
	agent: new Address(config(true).agent),
	to: new Address(SHOP),
	amount: xlm(1),
	note: `report ${id}`,
	expires_at: BigInt(Math.floor(Date.now() / 1000) + 3_600),
	uses_left: 1,
	every_s: 0n,
	last_paid: 0n,
	cancelled: false,
	...change,
})

async function stubChain(page: Page, chain: FakeChain) {
	await page.route("https://rpc.test/", async (r) => {
		if (chain.down) return r.abort()
		const { id, method, params } = r.request().postDataJSON() as { id: number; method: string; params?: { transaction: string } }
		const reply = (result: unknown) => r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { jsonrpc: "2.0", id, result } })
		if (method !== "simulateTransaction") return reply(LEDGER)
		const tx = TransactionBuilder.fromXDR(params!.transaction, PASSPHRASE)
		const op = "operations" in tx ? tx.operations[0] : undefined
		if (op?.type !== "invokeHostFunction" || op.func.type !== "hostFunctionTypeInvokeContract") return r.abort()
		const { contractAddress, args } = op.func.invokeContract
		const target = Address.fromScAddress(contractAddress).toString()
		const usdcToken = Buffer.from(op.func.toXDR()).includes(contractBytes(config(true).quoteToken))
		const fn = op.func.invokeContract.functionName.toString()
		chain.reads?.push(`${fn} ${fn === "balance" ? (scValToNative(args[0]!) as string) : target}`)
		const answers: Record<string, () => xdr.ScVal> = {
			owner: () => nativeToScVal(chain.owners?.[target] ? chain.owners[target] : (target === LOCKED || chain.found?.includes(target)) && chain.locked ? chain.locked.owner : chain.owner, { type: "address" }),
			get_policy: () => {
				const agent = scValToNative(args[0]!) as string
				return nativeToScVal(agent === config(true).agent ? chain.policy : (chain.others?.[agent] ?? null))
			},
			count: () => nativeToScVal(BigInt(chain.locked?.payments.length ?? 0), { type: "u64" }),
			payments: () => paymentsVal(chain.locked?.payments ?? []),
			balance: () => nativeToScVal(usdcToken ? chain.usdc : chain.xlm, { type: "i128" }),
		}
		const retval = answers[fn]
		if (!retval) return r.abort()
		if (chain.slow && fn === "get_policy") await new Promise((done) => setTimeout(done, chain.slow))
		return reply({
			latestLedger: 1234,
			minResourceFee: "100",
			transactionData: new SorobanDataBuilder().build().toXDR("base64"),
			results: [{ auth: [], xdr: retval().toXDR("base64") }],
			events: [],
		})
	})
}
const contractBytes = (id: string) => StrKey.decodeContract(id)

// ------------------------------------------------------------------ fake wallet
type Call = { name: string; args: unknown[] }
type Wallet = { fail: Record<string, string>; delayMs: number; calls: Call[] }

/** Replaces the wallet and passkey code, which the build loads as its own file. */
const FAKE_OWNER = `
const w = (globalThis.__wallet ??= { fail: {}, delayMs: 0, calls: [] })
const plain = (v) => JSON.parse(JSON.stringify(v, (_, x) => typeof x === "bigint" ? x + "n" : x))
async function did(name, args, out) {
	w.calls.push({ name, args: plain(args) })
	await new Promise((r) => setTimeout(r, w.delayMs))
	if (w.fail[name]) throw new Error(w.fail[name])
	return out
}
const session = (kind) => ({
	kind, address: "${OWNER}", label: kind === "passkey" ? "Passkey smart account" : "Browser wallet",
	invoke: (...a) => did(a[1], a, "${TX}"),
	fund: (...a) => did("fund", a, "${TX}"),
	prove: () => did("prove", [], { token: "pass-" + (w.calls.filter((c) => c.name === "prove").length + 1), until: Date.now() + 3_000_000 }),
	disconnect: () => did("disconnect", []),
})
export const connectWallet = () => did("connectWallet", [], session("wallet"))
export const createPasskey = () => did("createPasskey", [], session("passkey"))
export const signInPasskey = async (_, prompt = true) => prompt ? did("signInPasskey", [], session("passkey")) : null
export const friendbot = (a) => did("friendbot", [a])
export const deployVault = (o, kind = "vaults") => did("deployVault", [o, kind], { contractId: kind === "vaults" ? "${OWN_VAULT}" : "${LOCKED}", txHash: "${TX}" })
`

export async function openWithWallet(page: Page, state: Partial<FakeChain> = {}, llmEnabled = true) {
	const chain: FakeChain = { owner: OWNER, policy: POLICY, xlm: xlm(20), usdc: 0n, ...state }
	await page.route(/fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.fulfill({ json: config(llmEnabled, !!chain.locked) }))
	for (const kind of ["vaults", "signed-vaults"]) {
		await page.route(`**/api/${kind}?owner=*`, (r) => {
			const found = kind === "vaults" ? chain.mine : chain.found
			if (found === "down") return r.fulfill({ status: 502, json: { error: "Could not read the ledger" } })
			return r.fulfill({ json: { vaults: new URL(r.request().url()).searchParams.get("owner") === OWNER ? (found ?? []) : [] } })
		})
	}
	await page.route("**/assets/owner-*.js", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_OWNER }))
	await stubChain(page, chain)
	await page.goto("/")
	await page.waitForFunction(() => "__wallet" in globalThis)
	const get = () => page.evaluate(() => (globalThis as unknown as { __wallet: Wallet }).__wallet)
	return {
		chain,
		calls: async (name: string) => (await get()).calls.filter((c) => c.name === name).map((c) => c.args),
		set: (o: Partial<Pick<Wallet, "fail" | "delayMs">>) => page.evaluate((x) => void Object.assign((globalThis as unknown as { __wallet: Wallet }).__wallet, x), o),
	}
}

export async function connect(page: Page, kind: "Connect wallet" | "Create passkey" | "Sign in" = "Create passkey") {
	await page.getByRole("button", { name: "Connect", exact: true }).click()
	await page.getByRole("dialog").getByRole("button", { name: kind }).click()
	if (kind === "Sign in") await page.getByRole("dialog").getByRole("button", { name: "On this device" }).click()
	await expect(page.getByRole("button", { name: "Disconnect" })).toBeVisible()
}
