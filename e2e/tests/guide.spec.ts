import { expect, test } from "@playwright/test"
import { open } from "./support"

test.beforeEach(async ({ page }) => {
	await page.route(/fonts\.g/, (r) => r.abort())
})

test("the guide is one click from the app, and leads back", async ({ page }) => {
	await open(page)
	await page.getByRole("contentinfo").getByRole("link", { name: "User guide" }).click()
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("OrbitGuard user guide")
	await page.getByRole("link", { name: "Open the app" }).click()
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Assume your AI agent gets hacked.")
})

test("every link and picture in the guide works", async ({ page }) => {
	await page.goto("/guide/")
	const links = await page.locator("a").evaluateAll((all) => all.map((a) => a.getAttribute("href") ?? ""))
	expect(links.length).toBeGreaterThan(12)
	for (const href of links) {
		if (href === "/") continue
		if (href.startsWith("/#")) expect(["demo", "locked", "guards", "vault", "proof"], href).toContain(href.slice(2))
		else {
			expect(href).toMatch(/^#./)
			await expect(page.locator(href), href).toHaveCount(1)
		}
	}
	const pictures = page.locator("main img")
	expect(await pictures.count()).toBeGreaterThan(0)
	for (const img of await pictures.all()) {
		await img.scrollIntoViewIfNeeded()
		await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth), (await img.getAttribute("src")) ?? "").toBeGreaterThan(0)
		expect(await img.getAttribute("alt")).toBeTruthy()
	}
})

test("on a phone the guide shows its phone pictures, at a size you can read", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 800 })
	await page.goto("/guide/")
	const pictures = page.locator("main .g-shot img")
	expect(await pictures.count()).toBe(5)
	for (const img of await pictures.all()) {
		await img.scrollIntoViewIfNeeded()
		await expect.poll(() => img.evaluate((i: HTMLImageElement) => (i.complete && i.naturalWidth > 0 ? i.currentSrc : ""))).toMatch(/-phone\.jpg$/)
		const [shown, real] = await img.evaluate((i: HTMLImageElement) => [i.clientWidth / i.clientHeight, i.naturalWidth / i.naturalHeight] as const)
		expect(Math.abs(shown - real), "not stretched").toBeLessThan(0.02)
	}
})

for (const width of [360, 390, 768, 1280]) {
	test(`the guide fits a ${width}px screen`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 })
		await page.goto("/guide/")
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
	})
}
