import { expect, test, type Page } from "@playwright/test"
import { accountOnPage, act, balance, copyVaultAddress, onChain, run, virtualPasskey, xlm } from "./support"

/** Sign in with phone, for real: the computer has no passkey at all, so every signature on the ledger came from the phone. */
test("a computer signs in with a phone, and the phone signs what the computer asks", async ({ page, browser, baseURL }) => {
	const phone = await (await browser.newContext({ baseURL, viewport: { width: 390, height: 780 } })).newPage()
	await virtualPasskey(phone)
	const heading = phone.getByRole("heading", { level: 1 })
	const txs: Record<string, string> = {}
	let address = ""
	let vault = ""
	/** Presses a button on the computer and approves it on the phone, once the phone says what it is. */
	const approved = async (pc: Page, button: string, says: string, success: string) => {
		const answer = phone.waitForRequest(/\/answer$/)
		const done = act(pc, button, success)
		await expect(heading).toHaveText(says)
		await phone.getByRole("button", { name: "Approve" }).click()
		await done
		return ((await answer).postDataJSON() as { hash: string }).hash
	}

	await test.step("the phone has an account and a vault", async () => {
		await phone.goto("/#vault")
		await act(phone, "Create passkey", "Passkey smart account deployed")
		address = (await accountOnPage(phone).getAttribute("title")) ?? ""
		await act(phone, "Create my own vault", "Your vault is live")
		vault = await copyVaultAddress(phone)
	})
	await test.step("the computer shows a code, and the phone approves it", async () => {
		await page.goto("/#vault")
		// Only the code's own link is needed; a scanner reads the same text from the picture.
		const link = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/phone")
		await page.getByRole("button", { name: "Sign in", exact: true }).click()
		await page.getByRole("button", { name: "On my phone" }).click()
		const { id } = (await (await link).json()) as { id: string }
		await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible()
		await phone.goto(`/#phone=${id}`)
		await expect(phone.locator(".phone-code")).toHaveText(await page.locator(".phone-code").innerText())
		// The phone knows this account already, so one approval is enough.
		await phone.getByRole("button", { name: "Yes, sign in on the computer" }).click()
		await expect(heading).toHaveText("You’re signed in on your computer")
		await expect(accountOnPage(page)).toHaveAttribute("title", address)
		await page.locator(".toast", { hasText: "Signed in with your phone" }).getByRole("button", { name: "Dismiss" }).click()
		expect(await copyVaultAddress(page)).toBe(vault)
	})
	await test.step("deposit, rules and withdrawal, each approved on the phone", async () => {
		txs.deposit = await approved(page, "Deposit", "Move 10 XLM into your vault", "Deposited 10 XLM")
		txs.rules = await approved(page, "Turn on rules", "Save rules for the RobProof agent", "Rules saved")
		txs.withdraw = await approved(page, "Withdraw", "Take 1 XLM out of your vault", "Withdrew 1 XLM")
		expect(await balance(vault)).toBe(xlm(9))
	})
	await test.step("the agent runs on their vault without another approval", async () => {
		await page.goto("/#guards")
		expect((await run(page, /Test payee allowlist/)).says).toContain("Wallet not approved")
		expect(await balance(vault)).toBe(xlm(9))
	})
	await test.step("signing out on the phone signs the computer out", async () => {
		await phone.getByRole("button", { name: "Sign out the computer" }).click()
		await page.goto("/#vault")
		await expect(page.getByRole("button", { name: "Create passkey" })).toBeVisible()
	})
	console.log(JSON.stringify({ address, vault, txs }, null, 2))
	for (const hash of Object.values(txs)) await onChain(hash, "SUCCESS")
})
