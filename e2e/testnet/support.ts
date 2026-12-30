import { Account, Address, Contract, Keypair, Networks, rpc, scValToNative, TransactionBuilder, type xdr } from "@stellar/stellar-sdk"
import { expect, type Page, type Response } from "@playwright/test"

export const testnet = new rpc.Server("https://soroban-testnet.stellar.org")
const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
const READER = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"

// ------------------------------------------------------------------ reading the ledger, not the page
async function read(contract: string, fn: string, ...args: xdr.ScVal[]): Promise<unknown> {
	const tx = new TransactionBuilder(new Account(READER, "0"), { fee: "100", networkPassphrase: Networks.TESTNET })
		.addOperation(new Contract(contract).call(fn, ...args))
		.setTimeout(30)
		.build()
	const sim = await testnet.simulateTransaction(tx)
	if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`could not read ${fn}`)
	return scValToNative(sim.result!.retval)
}
/** In stroops: 1 XLM is 10 000 000. */
export const balance = async (of: string) => (await read(XLM, "balance", new Address(of).toScVal())) as bigint
export const ownerOf = async (vault: string) => (await read(vault, "owner")) as string
export const xlm = (n: number) => BigInt(n) * 10_000_000n

export async function onChain(hash: string, status: "SUCCESS" | "FAILED") {
	expect(hash).toMatch(/^[0-9a-f]{64}$/)
	const tx = await testnet.pollTransaction(hash, { attempts: 20, sleepStrategy: () => 1000 })
	expect(tx.status).toBe(status)
}

// ------------------------------------------------------------------ what the page set in motion
type Step = { type: string; status?: string; txHash?: string; detail?: string }
type Answer = { hash?: string; steps?: Step[] }
const answers = new WeakMap<Page, Promise<Answer>[]>()

/** The app shows no hashes, so they are taken from the answers it gets: from the server, the relayer and Stellar. */
async function answerOf(r: Response): Promise<Answer> {
	const request = r.request()
	if (request.method() !== "POST") return {}
	try {
		const path = new URL(r.url()).pathname
		if (path.startsWith("/api/control/")) {
			const lines = (await r.text()).split("\n").filter(Boolean)
			return { steps: lines.map((l) => JSON.parse(l) as Step).filter((s) => s.type === "step") }
		}
		if (["/api/vaults", "/api/signed-vaults"].includes(path)) return { hash: ((await r.json()) as { txHash?: string }).txHash }
		if (path === "/api/relay") return { hash: ((await r.json()) as { data?: { hash?: string } }).data?.hash }
		if (request.postData()?.includes('"sendTransaction"')) return { hash: ((await r.json()) as { result?: { hash?: string } }).result?.hash }
	} catch {
		// not an answer about a transaction
	}
	return {}
}
function listen(page: Page): Promise<Answer>[] {
	let list = answers.get(page)
	if (!list) {
		answers.set(page, (list = []))
		page.on("response", (r) => void list!.push(answerOf(r)))
	}
	return list
}

/** Presses a button, waits for the app's own answer and returns the transaction it caused. */
export async function act(page: Page, button: string, success: string): Promise<string> {
	const heard = listen(page)
	const from = heard.length
	await page.getByRole("button", { name: button, exact: true }).click()
	const toast = page.locator(".toast").last()
	await expect(toast).toBeVisible()
	expect(await toast.innerText()).toContain(success)
	await expect(toast).toHaveClass(/toast-ok/)
	await toast.getByRole("button", { name: "Dismiss" }).click()
	return (await Promise.all(heard.slice(from))).findLast((a) => a.hash)?.hash ?? ""
}

/** Presses an agent test, waits until it passes and returns the transactions behind it, newest step last. */
export async function run(page: Page, button: string | RegExp) {
	const heard = listen(page)
	const from = heard.length
	await page.getByRole("button", { name: button, exact: true }).click()
	await expect(page.locator(".trace-result.ok")).toBeVisible({ timeout: 150_000 })
	const all = (await Promise.all(heard.slice(from))).flatMap((a) => a.steps ?? []).filter((s) => s.txHash && !/^HTTP/.test(s.detail ?? ""))
	const last = new Map(all.map((s) => [s.txHash!, s]))
	const hashes = (status: string) => [...last.values()].filter((s) => s.status === status).map((s) => s.txHash!)
	return { blocked: hashes("blocked"), passed: hashes("ok"), says: await page.locator(".trace").innerText() }
}

/** Gives the agent an order on the Pay page and returns its answer, with the transactions behind it. */
export async function order(page: Page, press: () => Promise<void>) {
	const heard = listen(page)
	const from = heard.length
	await press()
	await expect(page.locator(".pay-now")).toBeVisible()
	const answers = page.locator(".pay-answer")
	await expect(answers.first()).toBeVisible({ timeout: 150_000 })
	const steps = (await Promise.all(heard.slice(from))).flatMap((a) => a.steps ?? []).filter((s) => s.txHash)
	const hash = (status: string) => steps.findLast((s) => s.status === status)?.txHash ?? ""
	return { paid: hash("ok"), refused: hash("blocked"), says: await page.locator(".pay-answers").innerText() }
}

/** The open vault's address, by the button an owner uses for it. */
export async function copyVaultAddress(page: Page) {
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
	await page.goto("/#vault")
	await expect(page.locator(".vault-picker")).toContainText("Your vault")
	await page.locator(".vault-picker").getByRole("button", { name: "Copy vault address" }).click()
	await expect(page.locator(".toast-ok").last()).toContainText("Vault address copied")
	await page.locator(".toast-ok").last().getByRole("button", { name: "Dismiss" }).click()
	const address = await page.evaluate(() => navigator.clipboard.readText())
	expect(address).toMatch(/^C[A-Z2-7]{55}$/)
	return address
}
/** The connected account, as the owner's page shows it. */
export const accountOnPage = (page: Page) => page.locator(".identity [title]").first()

// ------------------------------------------------------------------ owners
/** A software passkey: it stands in for the device's own screen lock and approves every prompt. */
export async function virtualPasskey(page: Page) {
	const cdp = await page.context().newCDPSession(page)
	await cdp.send("WebAuthn.enable")
	await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
	})
	return cdp
}

/**
 * A wallet with a throwaway Testnet key, behind the same Stellar Wallets Kit window as any other: the kit finds it where
 * it looks for the Rabet extension. It signs for real and approves every prompt. What a wallet app's own window
 * shows and asks still needs a person.
 */
export async function testWallet(page: Page, key = Keypair.random()) {
	await page.exposeFunction("signWithTestKey", (envelope: string) => {
		const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET)
		tx.sign(key)
		return tx.toXDR()
	})
	await page.addInitScript((publicKey) => {
		const w = window as unknown as { rabet: object; signWithTestKey: (envelope: string) => Promise<string> }
		w.rabet = { connect: async () => ({ publicKey }), sign: async (envelope: string) => ({ xdr: await w.signWithTestKey(envelope) }) }
	}, key.publicKey())
	return key
}
export async function connectWallet(page: Page, key: Keypair) {
	await page.goto("/#vault")
	await page.getByRole("button", { name: "Connect wallet", exact: true }).click()
	await page.getByText("Rabet", { exact: true }).click()
	await expect(page.locator(".toast-ok").last()).toContainText("Wallet connected")
	await page.locator(".toast-ok").last().getByRole("button", { name: "Dismiss" }).click()
	await expect(accountOnPage(page)).toHaveAttribute("title", key.publicKey())
}

/** What the server answers when someone else asks it to run the agent on this vault. */
export async function strangersRun(page: Page, vault: string, action: string) {
	const post = (path: string, data: object, headers = {}) => page.request.post(path, { data, headers })
	const nobody = await post(`/api/control/${action}`, { vault })
	const key = Keypair.random()
	await testnet.fundAddress(key.publicKey())
	const { transaction } = (await (await page.request.get(`/api/auth?account=${key.publicKey()}`)).json()) as { transaction: string }
	const signed = TransactionBuilder.fromXDR(transaction, Networks.TESTNET)
	signed.sign(key)
	const proof = { transaction: signed.toXDR() }
	const { token } = (await (await post("/api/auth", proof)).json()) as { token: string }
	const stranger = await post(`/api/control/${action}`, { vault }, { Authorization: `Bearer ${token}` })
	return { nobody: nobody.status(), stranger: stranger.status(), usedAgain: (await post("/api/auth", proof)).status() }
}
