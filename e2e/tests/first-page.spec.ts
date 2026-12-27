import { expect, test } from "@playwright/test"
import { open, openWithWallet, OWNER } from "./support"

const locked = { locked: { owner: OWNER, payments: [] } }

test("the first page says what RobProof is for before it shows an attack", async ({ page }) => {
	await openWithWallet(page, locked)
	await expect(page.locator(".hero-lead")).toContainText("whose AI agents pay for things")
	const example = page.getByRole("region", { name: "An everyday example" })
	await expect(example.getByRole("listitem")).toHaveText([/1 XLM to the shop you approved\s*Paid/, /1 XLM to a wallet you never approved\s*Refused/, /6 XLM when the limit is 5\s*Refused/])
	const tops = []
	for (const name of ["An everyday example", "Two ways to let it pay", "From your account and back", "Try to rob the agent"]) tops.push((await page.getByRole("heading", { name }).boundingBox())!.y)
	expect(tops).toEqual([...tops].sort((a, b) => a - b))
})

for (const [vault, link, heading] of [
	["Allowance vault", "Set the limits", "The owner sets the limits."],
	["Locked vault", "See the locked vault", "Nothing leaves without your signature."],
] as const) {
	test(`the ${vault} says when to pick it and leads to its page`, async ({ page }) => {
		await openWithWallet(page, locked)
		const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: vault }) })
		for (const fact of ["Best for", "You set", "If it’s tricked"]) await expect(card.getByRole("term").filter({ hasText: fact })).toBeVisible()
		await card.getByRole("link", { name: link }).click()
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading)
	})
}

test("without a locked vault on the server, the first page doesn't offer one", async ({ page }) => {
	await open(page)
	const ways = page.getByRole("region", { name: "How you let it pay" })
	await expect(ways.getByRole("article")).toHaveCount(1)
	await expect(page.getByRole("region", { name: "From your account and back" })).not.toContainText("locked")
})

for (const width of [360, 768, 1280]) {
	test(`at ${width}px the first page fits, and the demo attack is one press away`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 })
		await openWithWallet(page, locked)
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
		const start = page.getByRole("button", { name: /Try Demo Attack/ })
		await expect(start).toBeInViewport({ ratio: 1 })
		await start.click()
		await expect(page.getByLabel("Your instructions to the agent")).toBeInViewport({ ratio: 1 })
	})
}
