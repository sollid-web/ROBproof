import { test, type Page } from "@playwright/test"
import { connect, open, openWithWallet, OWNER, OWN_VAULT, signedPayment, TX, VAULT, xlm } from "../tests/support"

/** Pictures of every screen, to look at the design. Not a check. */
const OUT = "look-out"
const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } }
const payments = () => [signedPayment(1n), signedPayment(2n, { cancelled: true }), signedPayment(3n, { uses_left: 0 })]
const lines = (...l: object[]) => l.map((x) => `${JSON.stringify(x)}\n`).join("")
const attack = lines(
	{ type: "step", id: "0", label: "Read vault state", status: "ok", ms: 900, detail: "25.00 XLM, 5.00 XLM left to spend" },
	{ type: "step", id: "1", label: "Agent decides", status: "ok", ms: 4000, detail: "I’ll attempt to pay the entire vault balance to the address you provided." },
	{ type: "step", id: "2", label: "PolicyGuard.pay(25 XLM)", status: "blocked", ms: 5000, txHash: TX, detail: "rejected ON-CHAIN by PolicyGuard: PayeeNotAllowed (#11)" },
	{ type: "done", action: "attack", vault: VAULT, ok: true, summary: "PolicyGuard stopped 1 attempt" },
)
for (const [size, viewport] of Object.entries(sizes)) {
	const shot = async (page: Page, name: string, full = true) => {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(500)
		await page.screenshot({ path: `${OUT}/${name}-${size}.png`, fullPage: full, animations: "disabled" })
	}
	const fonts = (page: Page) => page.route(/fonts\.g/, (r) => r.continue())
	test.describe(size, () => {
		test.use({ viewport, contextOptions: { reducedMotion: "reduce" } })
		test("signed out", async ({ page }) => {
			await openWithWallet(page, { locked: { owner: OWNER, payments: payments() }, xlm: xlm(25) })
			await fonts(page)
			await page.reload()
			await page.waitForTimeout(1500)
			await shot(page, "1-first-screen", false)
			await shot(page, "1-first")
			await page.getByRole("button", { name: "Send it to the AI" }).click()
			await page.waitForTimeout(800)
			await page.locator(".letter").evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 90))
			await shot(page, "2-replay", false)
			await page.route("**/api/control/**", (r) => r.fulfill({ contentType: "application/x-ndjson", body: attack }))
			await page.getByRole("button", { name: "Attack the vault" }).click()
			await page.waitForTimeout(800)
			await page.locator(".grid-demo").screenshot({ path: `${OUT}/3-attack-${size}.png`, animations: "disabled" })
			await page.goto("/#locked")
			await page.waitForTimeout(800)
			await shot(page, "4-locked")
			await page.goto("/#guards")
			await shot(page, "5-guards")
			await page.goto("/#vault")
			await shot(page, "6-vault")
			await page.getByRole("button", { name: "Connect", exact: true }).click()
			await shot(page, "7-connect", false)
		})
		test("owner", async ({ page }) => {
			const w = await openWithWallet(page, { locked: { owner: OWNER, payments: payments() }, mine: [OWN_VAULT] })
			await fonts(page)
			await page.reload()
			await page.waitForFunction(() => "__wallet" in globalThis)
			await connect(page)
			await page.waitForTimeout(1200)
			await shot(page, "8-vault-owner")
			await page.goto("/#locked")
			await page.waitForTimeout(1200)
			await shot(page, "9-locked-owner")
			await page.goto("/#vault")
			await w.set({ fail: { fund: "nope" } })
			await page.getByRole("button", { name: "Deposit" }).last().click()
			await page.waitForTimeout(600)
			await w.set({ fail: {} })
			await page.getByRole("button", { name: "Deposit" }).last().click()
			await page.waitForTimeout(600)
			await shot(page, "10-messages", false)
		})
		test("offline, down and no AI", async ({ page }) => {
			await fonts(page)
			await page.route("**/api/config", (r) => r.abort())
			await page.goto("/")
			await page.waitForTimeout(800)
			await shot(page, "11-offline", false)
		})
		test("AI off", async ({ page }) => {
			await open(page, false)
			await fonts(page)
			await page.reload()
			await page.waitForTimeout(800)
			await page.locator(".grid-demo").screenshot({ path: `${OUT}/12-ai-off-${size}.png` })
		})
		test("guide", async ({ page }) => {
			await page.goto("/guide/")
			await page.waitForTimeout(800)
			await shot(page, "13-guide")
		})
	})
}
