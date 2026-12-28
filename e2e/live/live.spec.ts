import { expect, test } from "@playwright/test"

const OUT = "../out"
for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["small", { width: 360, height: 740 }], ["desktop", { width: 1280, height: 800 }]] as const) {
	test.describe(size, () => {
		test.use({ viewport, contextOptions: { reducedMotion: "reduce" } })
		test("pages", async ({ page }) => {
			const errors: string[] = []
			page.on("pageerror", (e) => errors.push(e.message))
			page.on("console", (m) => void (m.type() === "error" && errors.push(m.text())))
			page.on("response", (r) => void (r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`)))
			for (const tab of ["demo", "locked", "guards", "vault"]) {
				await page.goto(`/#${tab}`)
				await expect(page.locator(".view:visible h1")).toBeVisible()
				if (tab !== "guards") await expect(page.locator(tab === "locked" ? ".locked-balance .num" : ".tile-value:visible").first()).toHaveText(/^\d+\.\d\d/, { timeout: 30_000 })
				await page.evaluate(() => document.fonts.ready)
				await page.waitForTimeout(1500)
				expect(await page.evaluate(() => document.documentElement.scrollWidth), tab).toBeLessThanOrEqual(viewport.width)
				expect(await page.evaluate(() => document.fonts.check("800 40px Archivo") && document.fonts.check("400 16px 'Plus Jakarta Sans'"))).toBe(true)
				await page.screenshot({ path: `${OUT}/${tab}-${size}.png` })
			}
			await page.goto("/#demo")
			await page.getByRole("button", { name: "Send it to the AI" }).click()
			await expect(page.getByRole("region", { name: "So we tried it on our own AI." })).toContainText("The vault still holds 25 XLM")
			await page.locator(".says-no").screenshot({ path: `${OUT}/says-no-${size}.png` })
			await page.goto("/#vault")
			await page.getByRole("button", { name: "Connect", exact: true }).click()
			await expect(page.getByRole("dialog").getByRole("button", { name: "Sign in" })).toBeVisible()
			await page.getByRole("dialog").getByRole("button", { name: "Connect wallet" }).click()
			await page.waitForTimeout(4000)
			await page.screenshot({ path: `${OUT}/wallets-${size}.png` })
			await page.goto("/guide/")
			const pictures = page.locator("main img")
			for (const img of await pictures.all()) {
				await img.scrollIntoViewIfNeeded()
				await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
			}
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
			await page.screenshot({ path: `${OUT}/guide-${size}.png`, fullPage: true })
			console.log(size, "pictures in the guide:", await pictures.count(), "problems:", JSON.stringify(errors))
		})
	})
}
