import { expect, test, type Page } from "@playwright/test"
import { config, connect, open, openWithWallet, OWN_VAULT, OWNER, POLICY, THIEF, TX, VAULT, xlm } from "./support"

/** Every owner button and field, with a fake wallet and a fake chain. */
const okToast = (page: Page) => page.locator(".toast-ok").last()
const badToast = (page: Page) => page.locator(".toast-error").last()
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })

for (const [label, call, title] of [
	["Connect wallet", "connectWallet", "Wallet connected"],
	["Create passkey", "createPasskey", "Passkey smart account deployed"],
	["Sign in", "signInPasskey", "Signed in with passkey"],
] as const) {
	test(`"${label}" opens a session and leads to the vault`, async ({ page }) => {
		const wallet = await openWithWallet(page)
		await connect(page, label)
		await expect(page).toHaveURL(/#vault$/)
		await expect(okToast(page)).toContainText(title)
		expect(await wallet.calls(call)).toHaveLength(1)
		await expect(button(page, "Friendbot")).toHaveCount(label === "Connect wallet" ? 1 : 0)
	})
}

/** Nothing raw may reach the visitor: no links, error codes, class names or [object Object]. */
const RAW = /https?:|\[object|Error\b|#\d|undefined|webauthn/i

/** The real passkey and wallet code, not the fake: only the real thing sends the real messages. */
test("closing the real passkey prompt is not shown as an error", async ({ page, browserName }) => {
	test.skip(browserName !== "chromium", "only Chromium has a virtual passkey")
	await open(page)
	const cdp = await page.context().newCDPSession(page)
	await cdp.send("WebAuthn.enable")
	await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: false, automaticPresenceSimulation: true } })
	await page.goto("/#vault")
	for (const [name, title] of [["Create passkey", "No passkey created"], ["Sign in", "Not signed in"]] as const) {
		await button(page, name).click()
		const note = page.locator(".toast-info", { hasText: title })
		await expect(note).toBeVisible()
		expect(await note.innerText()).not.toMatch(RAW)
		await expect(button(page, name)).toBeEnabled()
	}
	await expect(page.locator(".toast-error")).toHaveCount(0)
})

test("closing the real wallet picker is not shown as an error", async ({ page }) => {
	await open(page)
	await page.goto("/#vault")
	await button(page, "Connect wallet").click()
	await expect(page.getByText("Powered by")).toBeVisible()
	const note = page.locator(".toast-info", { hasText: "No wallet connected" })
	await expect(async () => {
		// The close button is the picker's second one; it ignores clicks while the picker slides in.
		await page.locator("body > div:not(#root) button:visible").nth(1).click({ timeout: 1000 })
		await expect(note).toBeVisible({ timeout: 1000 })
	}).toPass({ timeout: 12_000 })
	expect(await note.innerText()).not.toMatch(RAW)
	await expect(page.locator(".toast-error")).toHaveCount(0)
	await expect(button(page, "Connect wallet")).toBeEnabled()
})

test("an owner who refuses to sign is told nothing was sent", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	const refusal = "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client."
	await wallet.set({ fail: { fund: refusal } })
	await button(page, "Deposit").click()
	await expect(page.locator(".toast-info")).toContainText("nothing was sent")
	await expect(page.locator(".toast-error")).toHaveCount(0)
})

for (const [raw, plain] of [
	["HostError: Error(Contract, #10)\nEvent log (newest first): ...", "enough money"],
	["HostError: Error(Auth, InvalidAction)", "Only the vault’s owner"],
	["Failed to fetch", "couldn’t reach the network"],
	["TypeError: Cannot read properties of undefined (reading 'x')", "Something went wrong"],
	["transaction abc FAILED: https://example.test", "Something went wrong"],
] as const) {
	test(`"${raw.slice(0, 40)}" becomes plain English`, async ({ page }) => {
		const wallet = await openWithWallet(page)
		await connect(page)
		await wallet.set({ fail: { withdraw: raw } })
		await button(page, "Withdraw").click()
		await expect(badToast(page)).toContainText("Withdrawal didn’t go through")
		await expect(badToast(page)).toContainText(plain)
		expect(await badToast(page).innerText()).not.toMatch(RAW)
	})
}

test("while one connection is open, no other can be started", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await wallet.set({ delayMs: 1500 })
	await page.goto("/#vault")
	await button(page, "Create passkey").dblclick()
	await expect(page.getByRole("button", { name: "Creating…" })).toBeDisabled()
	await expect(button(page, "Connect wallet")).toBeDisabled()
	await expect(button(page, "Sign in")).toBeDisabled()
	await expect(button(page, "Disconnect")).toBeVisible()
	expect(await wallet.calls("createPasskey")).toHaveLength(1)
})

test("a visitor creates their own vault, and a failure leaves them on the demo", async ({ page }) => {
	const wallet = await openWithWallet(page, { owner: THIEF })
	await connect(page)
	await wallet.set({ fail: { deployVault: "Rate limited, try again shortly" } })
	await button(page, "Create my own vault").click()
	await expect(badToast(page)).toContainText("Too many tries")
	expect(await page.evaluate(() => localStorage.getItem("orbitguard.vault"))).toBeNull()

	await wallet.set({ fail: {}, delayMs: 500 })
	await button(page, "Create my own vault").dblclick()
	await expect(okToast(page)).toContainText("Your vault is live")
	expect(await wallet.calls("deployVault")).toEqual([[OWNER, "vaults"], [OWNER, "vaults"]]) // one failed, one from the double click
	expect(await page.evaluate(() => localStorage.getItem("orbitguard.vault"))).toBe(OWN_VAULT)
	await button(page, "Back to demo vault").click()
	expect(await page.evaluate(() => localStorage.getItem("orbitguard.vault"))).toBe(VAULT)
})

test("Deposit sends the typed amount once, even when double-clicked", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await wallet.set({ delayMs: 500 })
	await page.getByLabel("Fund vault (XLM)").fill("2.5")
	await button(page, "Deposit").dblclick()
	await expect(okToast(page)).toContainText("Deposited 2.5 XLM into the vault")
	await expect(okToast(page).getByRole("link")).toHaveAttribute("href", new RegExp(TX))
	expect(await wallet.calls("fund")).toEqual([[VAULT, 2.5]])
})

test("Withdraw sends the right token, amount and destination", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	const amount = page.getByLabel("Withdraw to your account")
	await expect(page.getByLabel("Token")).toHaveValue("xlm")
	await page.getByLabel("Token").selectOption("usdc")
	await amount.fill("1.5")
	await button(page, "Withdraw").click()
	await expect(okToast(page)).toContainText("Withdrew 1.5 USDC")
	await page.getByLabel("Token").selectOption("xlm")
	await amount.fill("3")
	await button(page, "Withdraw").click()
	await expect(okToast(page)).toContainText("Withdrew 3 XLM")
	const { token, quoteToken } = config(true)
	expect(await wallet.calls("withdraw")).toEqual([
		[VAULT, "withdraw", { token: quoteToken, to: OWNER, amount: "15000000n" }],
		[VAULT, "withdraw", { token, to: OWNER, amount: "30000000n" }],
	])
})

for (const bad of ["", "0", "-1", "abc", "0.00000001", "Infinity"]) {
	test(`an amount of "${bad}" cannot be deposited or withdrawn`, async ({ page }) => {
		await openWithWallet(page)
		await connect(page)
		await page.getByLabel("Fund vault (XLM)").fill(bad)
		await page.getByLabel("Withdraw to your account").fill(bad)
		await expect.soft(button(page, "Deposit")).toBeDisabled()
		await expect.soft(button(page, "Withdraw")).toBeDisabled()
	})
}

test("the limits are previewed, checked and saved as typed", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	const spend = page.getByLabel("Spending limit (XLM)", { exact: true })
	const wait = page.getByLabel("Wait between payments (seconds)", { exact: true })
	const save = button(page, "Save limits")
	for (const bad of ["", "0", "-5", "abc", "Infinity"]) {
		await spend.fill(bad)
		await expect(save).toBeDisabled()
	}
	await spend.fill("7.5")
	for (const bad of ["", "-1", "soon"]) {
		await wait.fill(bad)
		await expect(save).toBeDisabled()
	}
	await wait.fill("0")
	await expect(page.locator(".policy-preview")).toContainText("at most 7.5 XLM until you renew it, with no wait")
	await page.getByRole("slider", { name: /^Wait/ }).fill("20")
	await expect(wait).toHaveValue("20")
	await wait.press("Enter")
	await expect(okToast(page)).toContainText("Rules saved")
	const { agent, merchant } = config(true)
	expect(await wallet.calls("set_policy")).toEqual([[VAULT, "set_policy", { agent, max_spend: "75000000n", cooldown_ms: "20000n", payees: [merchant] }]])
})

test("the agent can be turned off, and turned on again", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await button(page, "Turn off agent").click()
	await expect(okToast(page)).toContainText("Agent turned off")
	wallet.chain.policy = null
	expect(await wallet.calls("revoke")).toEqual([[VAULT, "revoke", { agent: config(true).agent }]])
	await expect(button(page, "Turn off agent")).toBeDisabled()
	await expect(page.locator(".next-step")).toContainText("Turn on rules for the agent")
	await button(page, "Turn on rules").click()
	expect(await wallet.calls("set_policy")).toHaveLength(1)
})

test("while one action is being signed, no other can start", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page, "Connect wallet")
	await wallet.set({ delayMs: 1500 })
	await button(page, "Withdraw").click()
	await expect(page.getByRole("button", { name: "Signing…" })).toBeDisabled()
	for (const name of ["Deposit", "Save limits", "Turn off agent", "Friendbot"]) await expect(button(page, name)).toBeDisabled()
	await expect(button(page, "Deposit")).toBeEnabled()
})

test("a refusal from the contract is explained and nothing gets stuck", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await wallet.set({ fail: { withdraw: "HostError: Error(Auth, InvalidAction)", fund: "Failed to fetch" } })
	await button(page, "Withdraw").click()
	await expect(badToast(page)).toContainText("Only the vault’s owner can do this")
	await button(page, "Deposit").click()
	await expect(badToast(page)).toContainText("couldn’t reach the network")
	await expect(button(page, "Deposit")).toBeEnabled()
	await badToast(page).getByRole("button", { name: "Dismiss" }).click()
	await expect(page.locator(".toast", { hasText: "couldn’t reach the network" })).toHaveCount(0)
})

test("Friendbot funds the connected wallet, and Disconnect ends the session", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page, "Connect wallet")
	await button(page, "Friendbot").click()
	await expect(okToast(page)).toContainText("Funded with 10 000 testnet XLM")
	expect(await wallet.calls("friendbot")).toEqual([[OWNER]])
	await button(page, "Disconnect").click()
	expect(await wallet.calls("disconnect")).toHaveLength(1)
	await expect(button(page, "Create passkey")).toBeVisible()
	await expect(button(page, "Deposit")).toHaveCount(0)
})

test("the guide always names the next step and leads to its control", async ({ page }) => {
	const { chain } = await openWithWallet(page, { owner: THIEF, policy: null, xlm: 0n })
	await page.goto("/#vault")
	const guide = page.getByRole("region", { name: "What to do next" })
	const show = guide.getByRole("button", { name: "Show me where" })
	const step = (title: string) => expect(guide.getByRole("heading")).toHaveText(title, { timeout: 10_000 })
	await step("Connect to get started")
	await show.click()
	await expect(button(page, "Create passkey")).toBeInViewport()
	await button(page, "Create passkey").click()

	await step("Create your own vault")
	await show.click()
	await expect(button(page, "Create my own vault")).toBeFocused()
	chain.owner = OWNER
	await step("Add money to your vault")
	await show.click()
	await expect(page.getByLabel("Fund vault (XLM)")).toBeFocused()
	chain.xlm = xlm(10)
	await step("Turn on rules for the agent")
	await show.click()
	await expect(page.getByLabel("Spending limit (XLM)", { exact: true })).toBeFocused()
	chain.policy = { ...POLICY, max_spend: xlm(2) }
	await step("Your vault is protected")
	await guide.getByRole("link", { name: "Try to attack it" }).click()
	await expect(page.getByRole("button", { name: /Test overspend guardrail/ })).toContainText("tries to send 6 XLM, but it may only spend 2 XLM more")
})

test("on a phone, the owner's controls fit the screen", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 800 })
	await openWithWallet(page)
	await connect(page)
	await expect(button(page, "Deposit")).toBeVisible()
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})

test("signing in on a browser that has no vault yet opens the owner's own vault", async ({ page }) => {
	const asked: string[] = []
	await page.route("**/api/vaults?owner=*", (r) => {
		asked.push(new URL(r.request().url()).searchParams.get("owner") ?? "")
		return r.fulfill({ json: { vaults: [OWN_VAULT, VAULT] } })
	})
	await openWithWallet(page)
	await connect(page, "Sign in")
	await expect(page.locator(".vault-picker a")).toHaveAttribute("href", new RegExp(OWN_VAULT))
	expect(new Set(asked)).toEqual(new Set([OWNER]))
})

test("a vault lookup that fails leaves the demo vault open and shows no error", async ({ page }) => {
	await page.route("**/api/vaults?owner=*", (r) => r.fulfill({ status: 502, json: { error: "Could not read the ledger" } }))
	await openWithWallet(page)
	await connect(page, "Sign in")
	await expect(page.locator(".vault-picker a")).toHaveAttribute("href", new RegExp(VAULT))
	await expect(page.locator(".toast-error")).toHaveCount(0)
})
