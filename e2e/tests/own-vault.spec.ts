import { expect, test, type Page, type Route } from "@playwright/test"
import { connect, LOCKED, openWithWallet, OWN_VAULT, OWNER, signedPayment, THIEF, TX, VAULT, type FakeChain } from "./support"

/** A personal vault is its owner's: only they can open it here, or let RobProof's agent run on it. */
const mine: Partial<FakeChain> = { owner: THIEF, owners: { [OWN_VAULT]: OWNER }, mine: [OWN_VAULT], locked: { owner: THIEF, payments: [signedPayment(1n)] } }
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const picker = (page: Page) => page.locator(".vault-picker")
const stream = (r: Route, vault: string) => {
	const lines = [
		{ type: "step", id: "1", label: "PolicyGuard.pay(1 XLM → GDLTX…AHZV)", status: "blocked", txHash: TX, detail: "rejected ON-CHAIN by PolicyGuard: PayeeNotAllowed (#11) · ledger 7" },
		{ type: "done", action: "payee", vault, ok: true, summary: "Payee allowlist enforced on-chain" },
	]
	return r.fulfill({ contentType: "application/x-ndjson", body: lines.map((l) => `${JSON.stringify(l)}\n`).join("") })
}
type Run = { vault: string; pass: string | undefined }

/** Answers the agent's runs and keeps what each one was sent with. `known` says which passes the server accepts. */
async function runs(page: Page, known = (_pass: string | undefined) => true) {
	const sent: Run[] = []
	await page.route("**/api/control/**", (r) => {
		const { vault } = r.request().postDataJSON() as { vault: string }
		const pass = r.request().headers().authorization
		sent.push({ vault, pass })
		return known(pass) ? stream(r, vault) : r.fulfill({ status: 401, json: { error: "Only the vault's owner can test it. Approve that it's yours first." } })
	})
	return sent
}
async function attack(page: Page) {
	await page.goto("/#guards")
	await page.getByRole("button", { name: /Test payee allowlist/ }).click()
}
const passed = (page: Page) => expect(page.locator(".trace-result.ok")).toBeVisible()

test("the demo vault asks for no approval, even from someone who is connected", async ({ page }) => {
	const sent = await runs(page)
	const wallet = await openWithWallet(page, { ...mine, mine: [] })
	await connect(page)
	await attack(page)
	await expect(page.locator(".view-head:visible")).toContainText("You’re testing the demo vault.")
	await passed(page)
	expect(sent).toEqual([{ vault: VAULT, pass: undefined }])
	expect(await wallet.calls("prove")).toHaveLength(0)
	await expect(page.locator(".trace").getByRole("link", { name: "See it on Stellar" })).toHaveAttribute("href", `https://stellar.expert/explorer/testnet/tx/${TX}`)
})

test("on their own vault, the owner approves once and both kinds of vault use it", async ({ page }) => {
	const sent = await runs(page)
	const wallet = await openWithWallet(page, { ...mine, found: [LOCKED], locked: { owner: OWNER, payments: [] } })
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await attack(page)
	await passed(page)
	await expect(page.locator(".view-head:visible")).toContainText("You’re testing your own vault.")
	await expect(page.locator(".trace")).toContainText("Approve that this vault is yours")
	await expect(page.locator(".trace").getByRole("link"), "a personal vault's result has no public link").toHaveCount(0)
	await attack(page)
	await passed(page)
	await page.goto("/#locked")
	await button(page, "Try four ways to steal").click()
	await passed(page)
	expect(sent).toEqual([OWN_VAULT, OWN_VAULT, LOCKED].map((vault) => ({ vault, pass: "Bearer pass-1" })))
	expect(await wallet.calls("prove")).toHaveLength(1)
})

test("an owner who doesn't approve runs nothing, and isn't shown an error", async ({ page }) => {
	const sent = await runs(page)
	const wallet = await openWithWallet(page, mine)
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await wallet.set({ fail: { prove: "The operation either timed out or was not allowed." } })
	await attack(page)
	await expect(page.locator(".toast-info").last()).toContainText("Nothing was run")
	await expect(page.locator(".toast-error")).toHaveCount(0)
	await expect(page.getByRole("button", { name: /Test payee allowlist/ })).toBeEnabled()
	expect(sent).toEqual([])
})

test("after the server restarts, the owner is asked again once", async ({ page }) => {
	const sent = await runs(page, (pass) => pass === "Bearer pass-2")
	const wallet = await openWithWallet(page, mine)
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await attack(page)
	await passed(page)
	expect(sent.map((s) => s.pass)).toEqual(["Bearer pass-1", "Bearer pass-2"])
	expect(await wallet.calls("prove")).toHaveLength(2)
})

test("a server that keeps refusing is not asked for ever", async ({ page }) => {
	const sent = await runs(page, () => false)
	await openWithWallet(page, mine)
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await attack(page)
	await expect(page.locator(".toast-error")).toContainText("Only the vault's owner can test it")
	expect(sent).toHaveLength(2)
})

test("disconnecting closes the owner's vault and forgets the approval", async ({ page }) => {
	const sent = await runs(page)
	const wallet = await openWithWallet(page, mine)
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await attack(page)
	await passed(page)
	await page.goto("/#vault")
	await button(page, "Disconnect").click()
	await expect(picker(page)).toContainText("Demo vault")
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await attack(page)
	await passed(page)
	expect(sent.map((s) => s.pass)).toEqual(["Bearer pass-1", "Bearer pass-2"])
	expect(await wallet.calls("prove")).toHaveLength(2)
})

// ------------------------------------------------------------------ opening a vault
const type = async (page: Page, address: string) => {
	if (!(await page.getByLabel("Address of your vault").isVisible())) await button(page, "Open another…").click()
	await page.getByLabel("Address of your vault").fill(address)
	await button(page, "Open").click()
}
const problem = (page: Page) => page.locator(".vault-picker ~ [role=alert]")
test("someone else's vault stays closed: the page says whose it isn't, and reads no balance or rules", async ({ page }) => {
	const { chain } = await openWithWallet(page, { owner: THIEF, reads: [] })
	await page.goto("/#vault")
	await type(page, OWN_VAULT)
	await expect(problem(page)).toContainText("Connect the account that owns this vault first")
	await connect(page)
	await type(page, OWN_VAULT)
	await expect(problem(page)).toContainText("That vault belongs to someone else")
	await expect(picker(page)).toContainText("Demo vault")
	expect(chain.reads!.filter((r) => r.endsWith(OWN_VAULT))).toEqual([`owner ${OWN_VAULT}`])
	expect(await page.evaluate(() => localStorage.getItem("orbitguard.vault"))).toBeNull()
	for (const bad of ["hello", THIEF, OWN_VAULT.slice(0, -1)]) {
		await type(page, bad)
		await expect(problem(page)).toContainText("isn’t a vault’s address")
	}
	await button(page, "Cancel").click()
	await expect(problem(page)).toHaveCount(0)
})

test("a stranger's vault left in the browser is never opened", async ({ page }) => {
	await page.addInitScript((v) => localStorage.setItem("orbitguard.vault", v), OWN_VAULT)
	const { chain } = await openWithWallet(page, { owner: THIEF, reads: [] })
	await connect(page)
	await expect(button(page, "Create my own vault")).toBeVisible()
	await expect.poll(() => chain.reads!.includes(`owner ${OWN_VAULT}`)).toBe(true)
	await expect(picker(page)).toContainText("Demo vault")
	expect(chain.reads!.filter((r) => r.endsWith(OWN_VAULT))).toEqual([`owner ${OWN_VAULT}`])
})

test("an owner opens an older vault by its address, and it is there again next time", async ({ page }) => {
	await openWithWallet(page, { ...mine, mine: [] })
	await connect(page)
	await type(page, ` ${OWN_VAULT} `)
	await expect(picker(page)).toContainText("Your vault")
	await expect(button(page, "Reset demo")).toHaveCount(0)
	await page.reload()
	await expect(picker(page), "nobody is connected yet").toContainText("Demo vault")
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	await button(page, "Back to demo vault").click()
	await expect(picker(page)).toContainText("Demo vault")
})

test("the owner can copy their vault's address, which is not on show", async ({ page, context, browserName }) => {
	test.skip(browserName !== "chromium", "only Chromium lets a test read the clipboard")
	await context.grantPermissions(["clipboard-read", "clipboard-write"])
	await openWithWallet(page, mine)
	await connect(page)
	await expect(picker(page)).toContainText("Your vault")
	expect(await page.locator("body").innerText()).not.toContain(OWN_VAULT.slice(0, 5))
	await button(page, "Copy vault address").click()
	await expect(page.locator(".toast-ok").last()).toContainText("Vault address copied")
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(OWN_VAULT)
})

for (const summary of ["preflight queue full; retry later", `sendTransaction TRY_AGAIN_LATER for ${TX}: `]) {
	test(`when Stellar is busy ("${summary.slice(0, 31)}"), the page says so in plain words`, async ({ page }) => {
		await page.route("**/api/control/**", (r) => r.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify({ type: "done", action: "payee", vault: VAULT, ok: false, summary })}\n` }))
		await openWithWallet(page, { ...mine, mine: [] })
		await attack(page)
		await expect(page.locator(".trace-result")).toHaveText("✖ Stellar’s test network is busy right now. Wait a minute, then try again.")
	})
}

test("on a phone, a long run ends with its result in view, above the menu", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 700 })
	await page.route("**/api/control/**", (r) => {
		const steps = Array.from({ length: 14 }, (_, i) => ({ type: "step", id: `${i}`, label: `Step ${i}`, status: "ok", detail: "done" }))
		const lines = [...steps, { type: "done", action: "payee", vault: VAULT, ok: true, summary: "Payee allowlist enforced on-chain" }]
		return r.fulfill({ contentType: "application/x-ndjson", body: lines.map((l) => `${JSON.stringify(l)}\n`).join("") })
	})
	await openWithWallet(page, { ...mine, mine: [] })
	await attack(page)
	await passed(page)
	const bottom = () => page.evaluate(() => document.querySelector(".tabs")!.getBoundingClientRect().top - document.querySelector(".trace-result")!.getBoundingClientRect().bottom)
	await expect.poll(bottom).toBeGreaterThanOrEqual(0)
	await expect(page.locator(".trace-result")).toBeInViewport({ ratio: 1 })
})
