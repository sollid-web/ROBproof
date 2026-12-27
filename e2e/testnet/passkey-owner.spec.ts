import { expect, test } from "@playwright/test"
import { accountOnPage, act, balance, copyVaultAddress, onChain, ownerOf, run, strangersRun, virtualPasskey, xlm } from "./support"

/**
 * One owner's whole journey, for real: Chrome's virtual passkey signs, the relayer pays the fees,
 * and every transaction is looked up on Stellar Testnet instead of trusting what the page says.
 */
test("a passkey owner creates, funds and limits a vault, the agent buys data, attacks fail, and the money comes back", async ({ page }) => {
	await virtualPasskey(page)
	const txs: Record<string, string> = {}
	const strip = page.getByRole("region", { name: "Live on-chain vault state" })
	const account = accountOnPage(page)
	let address = ""
	let vault = ""

	await test.step("create a passkey account", async () => {
		await page.goto("/#vault")
		await act(page, "Create passkey", "Passkey smart account deployed")
		address = (await account.getAttribute("title")) ?? ""
		expect(address).toMatch(/^C[A-Z2-7]{55}$/)
	})
	await test.step("create a vault", async () => {
		txs.createVault = await act(page, "Create my own vault", "Your vault is live")
		await onChain(txs.createVault, "SUCCESS")
		await expect(page.locator(".next-step")).toContainText("Add money to your vault")
		vault = await copyVaultAddress(page)
		expect(await ownerOf(vault)).toBe(address)
	})
	await test.step("deposit 10 XLM", async () => {
		txs.deposit = await act(page, "Deposit", "Deposited 10 XLM")
		await onChain(txs.deposit, "SUCCESS")
		await expect(strip).toContainText("10.00")
	})
	await test.step("turn on the rules", async () => {
		txs.setPolicy = await act(page, "Turn on rules", "Rules saved")
		await onChain(txs.setPolicy, "SUCCESS")
		await expect(strip).toContainText("Active")
	})
	await test.step("the agent buys the paid data for 1 XLM, after one approval that the vault is theirs", async () => {
		expect(await strangersRun(page, vault, "payee")).toEqual({ nobody: 401, stranger: 403, usedAgain: 401 })
		await page.goto("/#guards")
		const r = await run(page, /Test replay protection/)
		expect(r.says).toContain("Approve that this vault is yours")
		txs.agentPays = r.passed.at(-1) ?? ""
		await onChain(txs.agentPays, "SUCCESS")
		expect(await balance(vault)).toBe(xlm(9))
	})
	for (const [name, reason] of [["Test overspend guardrail", "Over the limit"], ["Test payee allowlist", "Wallet not approved"]] as const) {
		await test.step(`${name}: ${reason}`, async () => {
			await page.goto("/#guards")
			const r = await run(page, new RegExp(name))
			expect(r.says).toContain(reason)
			txs[reason] = r.blocked.at(-1) ?? ""
			await onChain(txs[reason], "FAILED")
		})
	}
	await test.step("withdraw 2 XLM: the attacks took nothing", async () => {
		await page.goto("/#vault")
		expect(await balance(vault)).toBe(xlm(9))
		await page.getByLabel("Withdraw to your account").fill("2")
		await page.getByLabel("Token").selectOption("xlm")
		txs.withdraw = await act(page, "Withdraw", "Withdrew 2 XLM")
		await onChain(txs.withdraw, "SUCCESS")
		expect(await balance(vault)).toBe(xlm(7))
	})
	await test.step("turn off the agent", async () => {
		txs.revoke = await act(page, "Turn off agent", "Agent turned off")
		await onChain(txs.revoke, "SUCCESS")
		await expect(strip).toContainText("Not active")
	})
	await test.step("a reload keeps the session", async () => {
		await page.reload()
		await expect(account).toHaveAttribute("title", address)
	})
	await test.step("disconnect, then sign in again on the same browser", async () => {
		await page.getByRole("button", { name: "Disconnect" }).click()
		await act(page, "Sign in", "Signed in with passkey")
		await expect(account).toHaveAttribute("title", address)
	})
	await test.info().attach("transactions.json", { body: JSON.stringify({ address, vault, txs }, null, 2), contentType: "application/json" })
	console.log(JSON.stringify({ address, vault, txs }, null, 2))
})

test("on a device that remembers nothing, sign-in brings back the account and its vault", async ({ page }) => {
	const cdp = await virtualPasskey(page)
	const account = accountOnPage(page)
	const picker = page.locator(".vault-picker")
	await page.goto("/#vault")
	await act(page, "Create passkey", "Passkey smart account deployed")
	const address = (await account.getAttribute("title")) ?? ""
	await act(page, "Create my own vault", "Your vault is live")
	await expect(page.locator(".next-step")).toContainText("Add money to your vault")
	const vault = await copyVaultAddress(page)

	await page.getByRole("button", { name: "Disconnect" }).click()
	await cdp.send("Storage.clearDataForOrigin", { origin: new URL(page.url()).origin, storageTypes: "indexeddb,local_storage" })
	await page.reload()
	await expect(picker).toContainText("Demo vault")

	await act(page, "Sign in", "Signed in with passkey")
	await expect(account).toHaveAttribute("title", address)
	expect(await copyVaultAddress(page)).toBe(vault)
	// Still the owner in practice, not only on screen: this needs a real signature.
	await onChain(await act(page, "Turn on rules", "Rules saved"), "SUCCESS")
})
