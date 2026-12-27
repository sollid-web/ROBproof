import { expect, test, type Page } from "@playwright/test"
import { config, connect, LOCKED, openWithWallet, OWNER, OWN_VAULT, SHOP, signedPayment, THIEF, VAULT, xlm } from "./support"

/** The Locked tab for an owner: every signature it asks for, with a fake wallet and a fake chain. */
const WASM = "01"
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const ok = (page: Page) => page.locator(".toast-ok").last()

async function openLocked(page: Page, payments = [signedPayment(1n, { uses_left: 0, last_paid: 5n }), signedPayment(2n), signedPayment(3n)], owner = OWNER) {
	const wallet = await openWithWallet(page, { locked: { owner, payments } })
	await connect(page)
	await page.goto("/#locked")
	// An owner sees every payment. Anyone else is looking at the demo, which shows its newest.
	await expect(page.locator(".signed-list li")).toHaveCount(owner === OWNER ? payments.length : 1)
	return wallet
}

test("the owner signs exactly the payment shown above the button", async ({ page }) => {
	const wallet = await openLocked(page)
	await page.getByLabel("Exactly (XLM)").fill("2.5")
	await page.getByLabel("For (public)").fill("Two reports")
	await page.getByLabel("Open for").selectOption("week")
	await expect(page.locator(".sign-form .policy-preview")).toContainText("You are signing: 2.5 XLM to GAMWW…")
	const before = Math.floor(Date.now() / 1000)
	await button(page, "Sign this payment").click()
	await expect(ok(page)).toContainText("Payment signed. No money has moved yet")
	const calls = await wallet.calls("sign_payment")
	expect(calls).toEqual([
		[LOCKED, "sign_payment", { agent: config(true).agent, to: SHOP, amount: "25000000n", note: "Two reports", expires_at: expect.stringMatching(/^\d+n$/) as string, uses: 1, every_s: "0n" }, WASM],
	])
	const open = Number.parseInt((calls[0]![2] as { expires_at: string }).expires_at) - before
	expect(open).toBeGreaterThanOrEqual(604_800)
	expect(open).toBeLessThan(604_800 + 60)
})

test("a repeating payment is signed with its count and its gap", async ({ page }) => {
	const wallet = await openLocked(page)
	await page.getByText("Repeat it, or use another agent").click()
	await page.getByLabel("How many times").fill("4")
	await page.getByLabel("At most once every").selectOption("week")
	await expect(page.locator(".sign-form .policy-preview")).toContainText("up to 4 times, at most once a week. 4 XLM in all.")
	await button(page, "Sign this payment").click()
	await expect(ok(page)).toContainText("Payment signed")
	expect((await wallet.calls("sign_payment"))[0]![2]).toMatchObject({ uses: 4, every_s: "604800n" })
})

test("bad terms can't be signed, and a thief's or unknown wallet is pointed out", async ({ page }) => {
	await openLocked(page)
	const sign = button(page, "Sign this payment")
	await page.getByLabel("Exactly (XLM)").fill("0")
	await expect(sign).toBeDisabled()
	await page.getByLabel("Exactly (XLM)").fill("1")
	await expect(sign).toBeEnabled()
	await page.getByLabel("Pay this wallet").fill(THIEF)
	await expect(page.getByText("If you sign this, the thief gets paid.")).toBeVisible()
	await page.getByLabel("Pay this wallet").fill(OWNER)
	await expect(page.getByText("This vault has never paid this wallet.")).toBeVisible()
})

test("the owner cancels one payment, and only open ones can be cancelled", async ({ page }) => {
	const wallet = await openLocked(page)
	await expect(button(page, /^Cancel payment/)).toHaveCount(2)
	await button(page, "Cancel payment 2").click()
	await expect(ok(page)).toContainText("Payment 2 cancelled")
	expect(await wallet.calls("cancel")).toEqual([[LOCKED, "cancel", { id: "2n" }, WASM]])
	wallet.chain.locked!.payments[1] = signedPayment(2n, { cancelled: true })
	await expect(button(page, /^Cancel payment/)).toHaveCount(1, { timeout: 15_000 })
	await expect(page.locator(".signed-list li").nth(1)).toContainText("Cancelled")
})

test("the owner cancels every open payment at once", async ({ page }) => {
	const wallet = await openLocked(page)
	await button(page, "Cancel all payments").click()
	await expect(ok(page)).toContainText("Every open payment is cancelled")
	expect(await wallet.calls("cancel_all")).toEqual([[LOCKED, "cancel_all", {}, WASM]])
	wallet.chain.locked!.payments = [signedPayment(1n, { cancelled: true })]
	await expect(button(page, "Cancel all payments")).toBeDisabled({ timeout: 15_000 })
})

test("deposit and withdraw send the typed amount, to and from the owner's account", async ({ page }) => {
	const wallet = await openLocked(page)
	const amount = page.getByLabel("Move money (XLM)")
	for (const bad of ["", "0", "-1", "abc", "0.00000001"]) {
		await amount.fill(bad)
		await expect(button(page, "Deposit")).toBeDisabled()
		await expect(button(page, "Withdraw")).toBeDisabled()
	}
	await amount.fill("3.5")
	await button(page, "Deposit").click()
	await expect(ok(page)).toContainText("Deposited 3.5 XLM")
	expect(await wallet.calls("fund")).toEqual([[LOCKED, 3.5]])
	await button(page, "Withdraw").click()
	await expect(ok(page)).toContainText("Withdrew 3.5 XLM to your account")
	expect(await wallet.calls("withdraw")).toEqual([[LOCKED, "withdraw", { token: config(true).token, to: OWNER, amount: `${xlm(3.5)}n` }, WASM]])
})

test("refusals are explained in this vault's own terms, and closing the prompt is not an error", async ({ page }) => {
	const wallet = await openLocked(page)
	await wallet.set({ fail: { cancel: "HostError: Error(Contract, #4)", withdraw: "HostError: Error(Contract, #10)", sign_payment: "The operation either timed out or was not allowed." } })
	await button(page, "Cancel payment 2").click()
	const bad = page.locator(".toast-error").last()
	await expect(bad).toContainText("The payment wasn’t cancelled")
	await expect(bad).toContainText("already made")
	await button(page, "Withdraw").click()
	await expect(bad).toContainText("enough money")
	await button(page, "Sign this payment").click()
	await expect(page.locator(".toast-info")).toContainText("nothing was sent")
})

test("someone who doesn't own the vault can only make their own", async ({ page }) => {
	const wallet = await openLocked(page, undefined, THIEF)
	const list = page.locator(".panel").filter({ has: page.getByRole("heading", { name: "Example: what the demo’s owner signed" }) })
	await expect(list.locator(`[title="${OWNER}"]`), "a visitor's own account is not on the demo owner's list").toHaveCount(0)
	await expect(button(page, "Sign this payment")).toHaveCount(0)
	await expect(button(page, /^Cancel/)).toHaveCount(0)
	await button(page, "Create my locked vault").click()
	await expect(ok(page)).toContainText("Your locked vault is ready")
	expect(await wallet.calls("deployVault")).toEqual([[OWNER, "signed-vaults"]])
})

/** The page names vaults in words, so a deposit shows which one is really open. */
async function opened(page: Page, wallet: Awaited<ReturnType<typeof openWithWallet>>) {
	const before = (await wallet.calls("fund")).length
	await button(page, "Deposit").click()
	await expect.poll(async () => (await wallet.calls("fund")).length).toBe(before + 1)
	return (await wallet.calls("fund")).at(-1)![0]
}
const vaultPill = (page: Page) => page.locator(".view:visible .bench .status-pill").first()

test("on a device that remembers nothing, the owner's locked vault opens and can be emptied", async ({ page }) => {
	const wallet = await openWithWallet(page, { locked: { owner: OWNER, payments: [signedPayment(1n)] }, found: [OWN_VAULT] })
	await connect(page, "Sign in")
	await page.goto("/#locked")
	await expect(vaultPill(page)).toHaveText("Your vault")
	await button(page, "Withdraw").click()
	await expect(ok(page)).toContainText("Withdrew 10 XLM")
	expect((await wallet.calls("withdraw"))[0]![0]).toBe(OWN_VAULT)
})

test("an owner with several locked vaults can reach each one", async ({ page }) => {
	const wallet = await openWithWallet(page, { locked: { owner: OWNER, payments: [] }, found: [OWN_VAULT, VAULT] })
	await connect(page, "Sign in")
	await page.goto("/#locked")
	await expect(vaultPill(page)).toHaveText("Your vault")
	expect(await opened(page, wallet), "the newest opens by itself").toBe(OWN_VAULT)
	await button(page, "Open my locked vault 1").click()
	await expect(button(page, "Open my locked vault 2")).toBeVisible()
	expect(await opened(page, wallet)).toBe(VAULT)
})

test("going back to the demo vault is remembered, and the way back stays open", async ({ page }) => {
	const wallet = await openWithWallet(page, { locked: { owner: OWNER, payments: [] }, found: [OWN_VAULT] })
	await connect(page, "Sign in")
	await page.goto("/#locked")
	await button(page, "Back to demo vault").click()
	await expect(vaultPill(page)).toHaveText("Demo vault")
	await page.goto("/#vault")
	await page.goto("/#locked")
	await expect(vaultPill(page)).toHaveText("Demo vault")
	await button(page, "Open my locked vault").click()
	await expect(vaultPill(page)).toHaveText("Your vault")
	expect(await opened(page, wallet)).toBe(OWN_VAULT)
})

test("a lookup that fails says so and can be tried again", async ({ page }) => {
	const { chain } = await openWithWallet(page, { locked: { owner: THIEF, payments: [] }, found: "down" })
	await connect(page, "Sign in")
	await page.goto("/#locked")
	await expect(page.getByText("We couldn’t check for your locked vaults.")).toBeVisible()
	chain.found = [OWN_VAULT]
	chain.locked!.owner = OWNER
	await button(page, "Check again").click()
	await expect(vaultPill(page)).toHaveText("Your vault")
})
