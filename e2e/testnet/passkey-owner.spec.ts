import { rpc } from "@stellar/stellar-sdk"
import { expect, test, type Page } from "@playwright/test"

/**
 * One owner's whole journey, for real: Chrome's virtual passkey signs, the relayer pays the fees,
 * and every transaction is looked up on Stellar Testnet instead of trusting what the page says.
 */
const testnet = new rpc.Server("https://soroban-testnet.stellar.org")

async function onChain(hash: string, status: "SUCCESS" | "FAILED") {
	expect(hash).toMatch(/^[0-9a-f]{64}$/)
	const tx = await testnet.pollTransaction(hash, { attempts: 20, sleepStrategy: () => 1000 })
	expect(tx.status).toBe(status)
}

/** Clicks, waits for the app's answer and returns the transaction it links to. */
async function act(page: Page, button: string, success: string) {
	await page.getByRole("button", { name: button, exact: true }).click()
	const toast = page.locator(".toast").last()
	await expect(toast).toBeVisible()
	expect(await toast.innerText()).toContain(success)
	await expect(toast).toHaveClass(/toast-ok/)
	const link = toast.getByRole("link")
	const hash = (await link.count()) ? ((await link.getAttribute("title")) ?? "") : ""
	await toast.getByRole("button", { name: "Dismiss" }).click()
	return hash
}

/** A software passkey: it stands in for the device's own screen lock and approves every prompt. */
async function virtualPasskey(page: Page) {
	const cdp = await page.context().newCDPSession(page)
	await cdp.send("WebAuthn.enable")
	await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
	})
	return cdp
}

test("a passkey owner creates, funds and limits a vault, sees attacks blocked, and takes the money back", async ({ page }) => {
	await virtualPasskey(page)
	const txs: Record<string, string> = {}
	const strip = page.getByRole("region", { name: "Live on-chain vault state" })
	const account = page.locator(".identity a").first()
	let address = ""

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
	for (const [name, reason] of [["Test overspend guardrail", "ExceedsSpendLimit"], ["Test payee allowlist", "PayeeNotAllowed"]] as const) {
		await test.step(`${name}: ${reason}`, async () => {
			await page.goto("/#guards")
			await page.getByRole("button", { name: new RegExp(name) }).click()
			await expect(page.locator(".trace-result.ok")).toBeVisible({ timeout: 90_000 })
			await expect(page.locator(".trace")).toContainText(reason)
			txs[reason] = (await page.locator(".trace-step.step-blocked a").last().getAttribute("title")) ?? ""
			await onChain(txs[reason], "FAILED")
		})
	}
	await test.step("withdraw 2 XLM: the attacks took nothing", async () => {
		await page.goto("/#vault")
		await expect(strip).toContainText("10.00")
		await page.getByLabel("Withdraw to your account").fill("2")
		await page.getByLabel("Token").selectOption("xlm")
		txs.withdraw = await act(page, "Withdraw", "Withdrew 2 XLM")
		await onChain(txs.withdraw, "SUCCESS")
		await expect(strip).toContainText("8.00")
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
	await test.info().attach("transactions.json", { body: JSON.stringify({ address, txs }, null, 2), contentType: "application/json" })
	console.log(JSON.stringify({ address, txs }, null, 2))
})

test("on a device that remembers nothing, sign-in brings back the account and its vault", async ({ page }) => {
	const cdp = await virtualPasskey(page)
	const account = page.locator(".identity a").first()
	const vault = page.locator(".vault-picker a")
	await page.goto("/#vault")
	await act(page, "Create passkey", "Passkey smart account deployed")
	const address = (await account.getAttribute("title")) ?? ""
	await act(page, "Create my own vault", "Your vault is live")
	await expect(page.locator(".next-step")).toContainText("Add money to your vault")
	const vaultLink = (await vault.getAttribute("href")) ?? ""

	await page.getByRole("button", { name: "Disconnect" }).click()
	await cdp.send("Storage.clearDataForOrigin", { origin: new URL(page.url()).origin, storageTypes: "indexeddb,local_storage" })
	await page.reload()
	await expect(vault).not.toHaveAttribute("href", vaultLink)

	await act(page, "Sign in", "Signed in with passkey")
	await expect(account).toHaveAttribute("title", address)
	await expect(vault).toHaveAttribute("href", vaultLink)
	// Still the owner in practice, not only on screen: this needs a real signature.
	await onChain(await act(page, "Turn on rules", "Rules saved"), "SUCCESS")
})
