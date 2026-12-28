import { test, type Page } from "@playwright/test"
import { connect, openWithWallet, OWNER, OWN_VAULT } from "../tests/support"

/** The guide's and the README's pictures. The demo pages answer from the live server; only the owner's page uses the test wallet. */
const OUT = "look-out/guide"
const LIVE = "https://robproof.up.railway.app"
const live = async (page: Page) => {
	await page.route(/localhost:5180\/api\//, async (r) => {
		const u = new URL(r.request().url())
		const answer = await r.fetch({ url: LIVE + u.pathname + u.search, timeout: 170_000 })
		await r.fulfill({ response: answer })
	})
	await page.goto("/")
	await page.locator(".tile-value", { hasText: /^\d/ }).first().waitFor({ timeout: 60_000 })
	await page.evaluate(() => document.fonts.ready)
}
const phone = { width: 390, height: 844 }
const desktop = { width: 1280, height: 800 }
test.describe.configure({ timeout: 240_000 })
for (const [size, viewport, scale] of [["", desktop, 1], ["-phone", phone, 2]] as const) {
	test.describe(`pictures${size}`, () => {
		test.use({ viewport, deviceScaleFactor: scale, contextOptions: { reducedMotion: "reduce" } })
		const jpg = (name: string) => ({ path: `${OUT}/${name}${size}.jpg`, type: "jpeg" as const, quality: 86, animations: "disabled" as const })
		test("demo", async ({ page }) => {
			await live(page)
			await page.screenshot(jpg("demo"))
		})
		test("attack and guards", async ({ page }) => {
			await live(page)
			await page.goto("/#guards")
			await page.getByRole("button", { name: /Test payee allowlist/ }).click()
			await page.locator(".trace-result.ok").waitFor({ timeout: 170_000 })
			await page.mouse.move(0, 0)
			await page.evaluate(() => (document.activeElement as HTMLElement).blur())
			await page.evaluate(() => scrollTo(0, 0))
			if (size) {
				await page.addStyleTag({ content: ".topbar{position:static!important}.tabs{display:none!important}" })
				await page.locator(".trace").screenshot(jpg("attack"))
			} else await page.screenshot(jpg("attack"))
		})
		test("locked", async ({ page }) => {
			await live(page)
			await page.goto("/#locked")
			await page.getByRole("button", { name: "Try four ways to steal" }).click()
			await page.locator(".trace-result:visible").waitFor({ timeout: 170_000 }).catch(() => {})
			console.log(size, await page.locator(".trace:visible").innerText())
			await page.mouse.move(0, 0)
			await page.evaluate(() => (document.activeElement as HTMLElement).blur())
			if (size) await page.addStyleTag({ content: ".topbar{position:static!important}.tabs{display:none!important}" })
			if (size) await page.locator(".trace:visible").screenshot(jpg("locked"))
			else {
				await page.evaluate(() => scrollTo(0, 0))
				await page.waitForTimeout(300)
				await page.screenshot({ ...jpg("locked"), fullPage: true })
			}
		})
		test("vault", async ({ page }) => {
			await openWithWallet(page, { locked: { owner: OWNER, payments: [] }, mine: [OWN_VAULT] })
			await page.route(/fonts\.g/, (r) => r.continue())
			await page.reload()
			await page.waitForFunction(() => "__wallet" in globalThis)
			await connect(page)
			await page.waitForTimeout(8000)
			await page.evaluate(() => document.fonts.ready)
			if (size) {
				await page.addStyleTag({ content: ".topbar{position:static!important}.tabs{display:none!important}" })
				await page.locator(".owner-group").first().screenshot(jpg("vault"))
			} else await page.screenshot({ ...jpg("vault"), fullPage: true })
		})
	})
}

test.describe("README", () => {
	test.use({ viewport: desktop, deviceScaleFactor: 1.6, contextOptions: { reducedMotion: "reduce" } })
	test("readme", async ({ page }) => {
		await live(page)
		await page.screenshot({ path: `${OUT}/readme-demo.jpg`, type: "jpeg", quality: 86 })
		await page.goto("/#guards")
		await page.waitForTimeout(500)
		await page.screenshot({ path: `${OUT}/readme-guards.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width: 1280, height: 1010 }, fullPage: true })
	})
})
