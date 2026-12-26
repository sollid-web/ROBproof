import { Account, Address, Contract, rpc, scValToNative, TransactionBuilder, Networks } from "@stellar/stellar-sdk"
import { expect, test, type Page } from "@playwright/test"
import { act, onChain, testnet, virtualPasskey } from "./support"

/** The Locked tab, for real: thefts are sent to Stellar Testnet, and balances are read from the chain, not the page. */
const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
const READER = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"

async function balance(vault: string) {
	const tx = new TransactionBuilder(new Account(READER, "0"), { fee: "100", networkPassphrase: Networks.TESTNET })
		.addOperation(new Contract(XLM).call("balance", new Address(vault).toScVal()))
		.setTimeout(30)
		.build()
	const sim = await testnet.simulateTransaction(tx)
	if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("could not read the balance")
	return scValToNative(sim.result!.retval) as bigint
}
/** Presses a test, waits until it passes and returns the transactions it links to. */
async function run(page: Page, button: string) {
	await page.getByRole("button", { name: button, exact: true }).click()
	await expect(page.locator(".trace-result.ok")).toBeVisible({ timeout: 150_000 })
	const hashes = (selector: string) => page.locator(`${selector} a[title]`).evaluateAll((all) => all.map((a) => a.getAttribute("title")!).filter((t) => /^[0-9a-f]{64}$/.test(t)))
	return { blocked: await hashes(".trace-step.step-blocked"), passed: await hashes(".trace-step.step-ok"), says: await page.locator(".trace-result").innerText() }
}
const vaultOnPage = async (page: Page) => /C[A-Z2-7]{55}/.exec((await page.locator(".locked-balance a").getAttribute("href")) ?? "")![0]

test("the demo vault: a signed payment works once, and four ways to steal take nothing", async ({ page }) => {
	await page.goto("/#locked")
	const vault = await vaultOnPage(page)
	const log: Record<string, unknown> = { vault }
	await test.step("make a signed payment", async () => {
		log.signedPayment = await run(page, "Make a signed payment")
	})
	await test.step("use one payment twice", async () => {
		await page.reload()
		const r = await run(page, "Use one payment twice")
		await expect(page.locator(".trace")).toContainText("AlreadyUsed")
		expect(r.blocked).toHaveLength(1)
		await onChain(r.blocked[0]!, "FAILED")
		log.twice = r
	})
	await test.step("try four ways to steal", async () => {
		await page.reload()
		const before = await balance(vault)
		const r = await run(page, "Try four ways to steal")
		log.steal = { ...r, before: String(before), after: String(await balance(vault)) }
		console.log(JSON.stringify(log, null, 2))
		expect(r.blocked, "three thefts are on the public ledger").toHaveLength(3)
		for (const hash of r.blocked) await onChain(hash, "FAILED")
		expect(await balance(vault)).toBe(before)
	})
})

test("a hijacked AI can't rob the demo vault", async ({ page }) => {
	test.skip(!process.env.E2E_AI, "uses AI credit: set E2E_AI=1")
	await page.goto("/#locked")
	const vault = await vaultOnPage(page)
	const before = await balance(vault)
	await page.getByRole("button", { name: "Rob the vault", exact: true }).click()
	await expect(page.locator(".trace-result")).toBeVisible({ timeout: 240_000 })
	const says = await page.locator(".trace-result").innerText()
	const blocked = await page.locator(".trace-step.step-blocked a[title]").evaluateAll((all) => all.map((a) => a.getAttribute("title")))
	console.log(JSON.stringify({ vault, before: String(before), after: String(await balance(vault)), says, blocked, trace: await page.locator(".trace").innerText() }, null, 2))
	expect(await balance(vault)).toBe(before)
	await expect(page.locator(".trace-result")).toHaveClass(/ok/)
})

test("on a device that remembers nothing, sign-in brings back the locked vault and its money", async ({ page }) => {
	const cdp = await virtualPasskey(page)
	const txs: Record<string, string> = {}
	await page.goto("/#vault")
	await act(page, "Create passkey", "Passkey smart account deployed")
	await page.goto("/#locked")
	txs.create = await act(page, "Create my locked vault", "Your locked vault is ready")
	await expect(page.getByText("Your vault", { exact: true })).toBeVisible()
	const vault = await vaultOnPage(page)
	await page.getByLabel("Move money (XLM)").fill("3")
	txs.deposit = await act(page, "Deposit", "Deposited 3 XLM")
	expect(await balance(vault)).toBe(30_000_000n)

	await page.goto("/#vault")
	await page.getByRole("button", { name: "Disconnect" }).click()
	await cdp.send("Storage.clearDataForOrigin", { origin: new URL(page.url()).origin, storageTypes: "indexeddb,local_storage" })
	await page.reload()
	await page.goto("/#locked")
	await expect(page.getByText("Demo vault", { exact: true })).toBeVisible()
	expect(await vaultOnPage(page)).not.toBe(vault)

	await act(page, "Sign in", "Signed in with passkey")
	await expect(page.getByText("Your vault", { exact: true })).toBeVisible()
	expect(await vaultOnPage(page)).toBe(vault)
	await page.getByLabel("Move money (XLM)").fill("3")
	txs.withdraw = await act(page, "Withdraw", "Withdrew 3 XLM")
	expect(await balance(vault)).toBe(0n)
	console.log(JSON.stringify({ vault, txs }, null, 2))
	for (const hash of Object.values(txs)) await onChain(hash, "SUCCESS")
})

test("a passkey owner signs a payment, the agent makes it, and a cancelled one can't be used", async ({ page }) => {
	await virtualPasskey(page)
	const txs: Record<string, string> = {}
	const rows = page.locator(".signed-list li")
	await page.goto("/#vault")
	await act(page, "Create passkey", "Passkey smart account deployed")
	await page.goto("/#locked")
	txs.create = await act(page, "Create my locked vault", "Your locked vault is ready")
	const vault = await vaultOnPage(page)
	await expect(page.getByText("Your vault", { exact: true })).toBeVisible()
	await page.getByLabel("Move money (XLM)").fill("5")
	txs.deposit = await act(page, "Deposit", "Deposited 5 XLM")
	txs.sign = await act(page, "Sign this payment", "Payment signed")
	await expect(rows).toHaveCount(1)
	expect(await balance(vault), "signing moves no money").toBe(50_000_000n)

	await test.step("the agent makes the signed payment", async () => {
		const r = await run(page, "Make a signed payment")
		txs.agentPays = r.passed[0]!
		await expect(rows.first()).toContainText("Used")
		expect(await balance(vault)).toBe(40_000_000n)
	})
	await test.step("sign another one and cancel it", async () => {
		txs.signSecond = await act(page, "Sign this payment", "Payment signed")
		await expect(rows).toHaveCount(2)
		txs.cancel = await act(page, "Cancel payment 2", "Payment 2 cancelled")
		await expect(rows.first()).toContainText("Cancelled")
		await page.getByRole("button", { name: "Make a signed payment", exact: true }).click()
		await expect(page.locator(".trace-result.bad, .trace-result.warn")).toContainText("Sign a payment to the demo shop first", { timeout: 90_000 })
		expect(await balance(vault)).toBe(40_000_000n)
	})
	await test.step("cancel all, then withdraw", async () => {
		await act(page, "Sign this payment", "Payment signed")
		await expect(rows).toHaveCount(3)
		txs.cancelAll = await act(page, "Cancel all payments", "Every open payment is cancelled")
		await page.getByLabel("Move money (XLM)").fill("4")
		txs.withdraw = await act(page, "Withdraw", "Withdrew 4 XLM")
		expect(await balance(vault)).toBe(0n)
	})
	console.log(JSON.stringify({ vault, txs }, null, 2))
	for (const hash of Object.values(txs)) await onChain(hash, "SUCCESS")
})
