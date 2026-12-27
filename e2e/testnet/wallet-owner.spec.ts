import { expect, test } from "@playwright/test"
import { accountOnPage, act, balance, connectWallet, copyVaultAddress, onChain, ownerOf, run, strangersRun, testnet, testWallet, xlm } from "./support"

/**
 * The standard owner's round trip, for real: a wallet with a throwaway key signs, pays its own fees, and every step
 * is looked up on Stellar Testnet instead of trusting what the page says.
 */
test("a wallet owner creates, funds and limits a vault, the agent buys data, an attack fails, and the money comes back", async ({ page, browser }) => {
	const key = await testWallet(page)
	const account = key.publicKey()
	const txs: Record<string, string> = {}
	const strip = page.getByRole("region", { name: "Live on-chain vault state" })
	let vault = ""

	await test.step("connect, and get free test money", async () => {
		await connectWallet(page, key)
		await act(page, "Friendbot", "Funded with 10 000 testnet XLM")
		expect((await testnet.getAccountEntry(account)).balance).toBeGreaterThan(xlm(9_000))
	})
	await test.step("create a vault: the ledger says it is theirs", async () => {
		txs.createVault = await act(page, "Create my own vault", "Your vault is live")
		await onChain(txs.createVault, "SUCCESS")
		vault = await copyVaultAddress(page)
		expect(await ownerOf(vault)).toBe(account)
	})
	await test.step("deposit 10 XLM", async () => {
		txs.deposit = await act(page, "Deposit", "Deposited 10 XLM")
		await onChain(txs.deposit, "SUCCESS")
		expect(await balance(vault)).toBe(xlm(10))
	})
	await test.step("turn on the rules", async () => {
		txs.setPolicy = await act(page, "Turn on rules", "Rules saved")
		await onChain(txs.setPolicy, "SUCCESS")
		await expect(strip).toContainText("Active")
	})
	await test.step("nobody else can run the agent on it, and an approval works once", async () => {
		expect(await strangersRun(page, vault, "payee")).toEqual({ nobody: 401, stranger: 403, usedAgain: 401 })
		expect(await balance(vault)).toBe(xlm(10))
	})
	await test.step("the agent buys the paid data for 1 XLM, and the same receipt can't be used again", async () => {
		await page.goto("/#guards")
		const r = await run(page, /Test replay protection/)
		expect(r.says, "the owner approved that the vault is theirs").toContain("Approve that this vault is yours")
		txs.agentPays = r.passed.at(-1) ?? ""
		await onChain(txs.agentPays, "SUCCESS")
		expect(await balance(vault)).toBe(xlm(9))
	})
	await test.step("a payment to a wallet the owner never approved is refused", async () => {
		const r = await run(page, /Test payee allowlist/)
		expect(r.says).toContain("Wallet not approved")
		expect(r.says, "one approval covers the visit").not.toContain("Approve that this vault is yours")
		txs.refused = r.blocked.at(-1) ?? ""
		await onChain(txs.refused, "FAILED")
		expect(await balance(vault)).toBe(xlm(9))
	})
	await test.step("withdraw 2 XLM", async () => {
		await page.goto("/#vault")
		await page.getByLabel("Withdraw to your account").fill("2")
		txs.withdraw = await act(page, "Withdraw", "Withdrew 2 XLM")
		await onChain(txs.withdraw, "SUCCESS")
		expect(await balance(vault)).toBe(xlm(7))
	})
	await test.step("turn off the agent", async () => {
		txs.revoke = await act(page, "Turn off agent", "Agent turned off")
		await onChain(txs.revoke, "SUCCESS")
		await expect(strip).toContainText("Not active")
	})
	await test.step("the same wallet in a browser that remembers nothing opens the same vault and empties it", async () => {
		const other = await (await browser.newContext()).newPage()
		await testWallet(other, key)
		await other.goto("/#vault")
		await expect(other.locator(".vault-picker")).toContainText("Demo vault")
		await connectWallet(other, key)
		expect(await copyVaultAddress(other)).toBe(vault)
		await other.getByLabel("Withdraw to your account").fill("7")
		txs.withdrawRest = await act(other, "Withdraw", "Withdrew 7 XLM")
		await onChain(txs.withdrawRest, "SUCCESS")
		expect(await balance(vault)).toBe(0n)
		await other.context().close()
	})
	await expect(accountOnPage(page)).toHaveAttribute("title", account)
	console.log(JSON.stringify({ account, vault, txs }, null, 2))
})

test("a wallet owner signs a payment in a locked vault, the agent makes it once, and thefts take nothing", async ({ page, browser }) => {
	const key = await testWallet(page)
	const txs: Record<string, string> = {}
	const pill = page.locator(".bench .status-pill").first()
	const amount = page.getByLabel("Move money (XLM)")

	await connectWallet(page, key)
	await act(page, "Friendbot", "Funded with 10 000 testnet XLM")
	await page.goto("/#locked")
	const created = page.waitForResponse((r) => r.url().endsWith("/api/signed-vaults") && r.request().method() === "POST")
	txs.create = await act(page, "Create my locked vault", "Your locked vault is ready")
	const { contractId: vault } = (await (await created).json()) as { contractId: string }
	await expect(pill).toHaveText("Your vault")
	expect(await ownerOf(vault)).toBe(key.publicKey())
	await amount.fill("5")
	txs.deposit = await act(page, "Deposit", "Deposited 5 XLM")
	txs.sign = await act(page, "Sign this payment", "Payment signed")
	expect(await balance(vault), "signing moves no money").toBe(xlm(5))

	await test.step("nobody else can make the agent use that signature", async () => {
		expect(await strangersRun(page, vault, "signed-buy")).toEqual({ nobody: 401, stranger: 403, usedAgain: 401 })
	})
	await test.step("the agent makes the signed payment", async () => {
		const r = await run(page, "Make a signed payment")
		txs.agentPays = r.passed[0] ?? ""
		await expect(page.locator(".signed-list li").first()).toContainText("Used")
		expect(await balance(vault)).toBe(xlm(4))
	})
	await test.step("four ways to steal take nothing", async () => {
		const r = await run(page, "Try four ways to steal")
		expect(r.blocked, "three thefts are on the public ledger").toHaveLength(3)
		for (const hash of r.blocked) await onChain(hash, "FAILED")
		expect(await balance(vault)).toBe(xlm(4))
	})
	await test.step("the same wallet in another browser finds the vault and takes the money back", async () => {
		const other = await (await browser.newContext()).newPage()
		await testWallet(other, key)
		await connectWallet(other, key)
		await other.goto("/#locked")
		await expect(other.locator(".bench .status-pill").first()).toHaveText("Your vault")
		await other.getByLabel("Move money (XLM)").fill("4")
		txs.withdraw = await act(other, "Withdraw", "Withdrew 4 XLM")
		await onChain(txs.withdraw, "SUCCESS")
		expect(await balance(vault)).toBe(0n)
		await other.context().close()
	})
	for (const hash of Object.values(txs)) await onChain(hash, "SUCCESS")
	console.log(JSON.stringify({ account: key.publicKey(), vault, txs }, null, 2))
})
