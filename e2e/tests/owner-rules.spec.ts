import { expect, test, type Page } from "@playwright/test"
import { config, connect, openWithWallet, POLICY, SHOP, THIEF, VAULT } from "./support"

/** The owner's choices as they reach the wallet: who the agent may pay, and which agent the rules are for. */
const WALLET = "GD3B3AJC4ILNI2O3CHJHQGWDH3HXT7HFWES35OPRWRMD5FDLEEOBYPIC"
const OWN_AGENT = "GBU3UEQZIIHMZD3ACS37ENPVZTJSHINRZDE2LOXMZBQETC4LZYBTAITP"
const DEMO_AGENT = config(true).agent
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const box = (page: Page) => page.getByLabel("Wallet address to approve")
const list = (page: Page) => page.getByRole("group", { name: "Approved wallets" }).getByRole("listitem")
const ok = (page: Page) => page.locator(".toast-ok").last()

async function useOwnAgent(page: Page) {
	await page.getByRole("radio", { name: /My own agent/ }).check()
	await page.getByLabel("Your agent’s address").fill(OWN_AGENT)
	await button(page, "Use this agent").click()
	await expect(page.locator(".policy-form")).toContainText("your own agent")
}

test("a wallet that is added and one that is removed both reach the vault's list", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await expect(list(page)).toHaveCount(1)
	await box(page).fill(WALLET)
	await button(page, "Add").click()
	await expect(list(page)).toHaveCount(2)
	await expect(list(page).nth(1)).toContainText("not saved yet")
	await button(page, `Remove ${SHOP}`).click()
	await expect(page.getByText("still approved on the vault until you save")).toBeVisible()
	expect(await wallet.calls("set_policy"), "nothing is signed before Save").toEqual([])
	await button(page, "Save limits").click()
	await expect(ok(page)).toContainText("Rules saved")
	expect(await wallet.calls("set_policy")).toEqual([[VAULT, "set_policy", { agent: DEMO_AGENT, max_spend: "50000000n", cooldown_ms: "10000n", payees: [WALLET] }]])
})

test("Enter in the wallet box adds the wallet and never signs", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await box(page).fill(WALLET)
	await box(page).press("Enter")
	await expect(list(page)).toHaveCount(2)
	await box(page).fill("not an address")
	await box(page).press("Enter")
	await expect(page.getByRole("alert")).toContainText("isn’t a Stellar address")
	await expect(list(page)).toHaveCount(2)
	expect(await wallet.calls("set_policy")).toEqual([])
})

test("rules can't be saved while a typed address has not been added", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await box(page).fill(WALLET)
	await expect(button(page, "Save limits")).toBeDisabled()
	await expect(page.locator(".policy-preview")).toContainText("haven’t added it")
	await page.getByLabel("Spending limit (XLM)", { exact: true }).press("Enter")
	expect(await wallet.calls("set_policy")).toEqual([])
	await box(page).fill("")
	await expect(button(page, "Save limits")).toBeEnabled()
})

test("the rules and the off switch go to the owner's own agent", async ({ page }) => {
	const wallet = await openWithWallet(page, { policy: null })
	await connect(page)
	await useOwnAgent(page)
	await button(page, "Turn on rules").click()
	await expect(ok(page)).toContainText("Rules saved")
	expect(await wallet.calls("set_policy")).toEqual([[VAULT, "set_policy", { agent: OWN_AGENT, max_spend: "50000000n", cooldown_ms: "10000n", payees: [SHOP] }]])
	wallet.chain.others = { [OWN_AGENT]: POLICY }
	await expect(button(page, "Turn off agent")).toBeEnabled({ timeout: 15_000 })
	await expect(page.locator(".next-step")).toContainText("run your agent on your computer")
	await button(page, "Turn off agent").click()
	await expect(ok(page)).toContainText("Agent turned off")
	expect(await wallet.calls("revoke")).toEqual([[VAULT, "revoke", { agent: OWN_AGENT }]])
})

test("the page won't switch back to the OrbitGuard agent while the own agent can still spend", async ({ page }) => {
	const { chain } = await openWithWallet(page, { policy: null, others: { [OWN_AGENT]: POLICY } })
	await connect(page)
	await useOwnAgent(page)
	const demo = page.getByRole("radio", { name: /OrbitGuard agent/ })
	await expect(button(page, "Turn off agent")).toBeEnabled()
	await demo.click()
	await expect(page.getByRole("alert")).toContainText("Press Turn off agent first")
	await expect(demo).not.toBeChecked()
	await expect(page.locator(".policy-form")).toContainText("your own agent")
	chain.others = {}
	await expect(button(page, "Turn off agent")).toBeDisabled({ timeout: 15_000 })
	await demo.click()
	await expect(demo).toBeChecked()
	await expect(page.locator(".policy-form")).toContainText("the OrbitGuard agent")
})

test("the owner is told that the OrbitGuard agent can still spend, and can turn it off", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page)
	await useOwnAgent(page)
	const notice = page.locator(".agent-choice .notice")
	await expect(notice).toContainText("both agents can spend")
	await button(page, "Turn off OrbitGuard agent").click()
	await expect(ok(page)).toContainText("OrbitGuard agent turned off")
	expect(await wallet.calls("revoke")).toEqual([[VAULT, "revoke", { agent: DEMO_AGENT }]])
	wallet.chain.policy = null
	await expect(notice).toHaveCount(0, { timeout: 15_000 })
})

test("approving the demo thief's wallet comes with a warning", async ({ page }) => {
	await openWithWallet(page)
	await connect(page)
	await box(page).fill(THIEF)
	await button(page, "Add").click()
	await expect(list(page).nth(1)).toContainText("attacks on your vault will get through")
})

test("a wallet added right after picking an agent is not lost while its rules load", async ({ page }) => {
	const wallet = await openWithWallet(page, { policy: null })
	await connect(page)
	wallet.chain.slow = 2_500
	await useOwnAgent(page)
	await expect(box(page), "nothing can be typed into a form that is about to be replaced").toBeDisabled()
	await expect(button(page, "Turn on rules")).toBeDisabled()
	await box(page).fill(WALLET) // waits until the form is ready
	await button(page, "Add").click()
	await page.waitForTimeout(3_000)
	await expect(list(page)).toHaveCount(2)
	await button(page, "Turn on rules").click()
	await expect(ok(page)).toContainText("Rules saved")
	expect((await wallet.calls("set_policy"))[0]![2]).toMatchObject({ payees: [SHOP, WALLET] })
})
