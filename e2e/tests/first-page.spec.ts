import { expect, test } from "@playwright/test"
import { connect, open, openWithWallet, OWNER } from "./support"

const locked = { locked: { owner: OWNER, payments: [] } }

test("the first page tells what happened, then shows RobProof stop it, then how it works", async ({ page }) => {
	await openWithWallet(page, locked)
	const tops = []
	for (const name of [
		"Give your AI agent a budget, not your wallet.",
		"A stranger wrote in Morse code. An AI paid.",
		"Nothing stood between the AI and the money.",
		"So we tried it on our own AI.",
		"Try to rob the agent",
		"It was not the only time.",
		"You write the rules once.",
		"Questions",
	]) tops.push((await page.getByRole("heading", { name, exact: true }).boundingBox())!.y)
	expect(tops).toEqual([...tops].sort((a, b) => a - b))
})

test("every real case names its source", async ({ page }) => {
	await open(page)
	const story = page.getByRole("region", { name: "A stranger wrote in Morse code. An AI paid." })
	await expect(story).toContainText("Most of it was sent back later")
	for (const source of ["Crypto Times", "AI Incident Database", "BeInCrypto"]) await expect(story.getByRole("link", { name: source })).toHaveAttribute("href", /^https:/)
	const cases = page.getByRole("region", { name: "It was not the only time." }).getByRole("article")
	await expect(cases).toHaveCount(2)
	for (const c of await cases.all()) await expect(c.getByRole("link")).toHaveAttribute("href", /^https:/)
})

test("the recorded attack plays without using an AI run, says it is a recording, and can be checked", async ({ page }) => {
	const runs: string[] = []
	await page.route("**/api/control/**", (r) => (runs.push(r.request().url()), r.abort()))
	await open(page)
	const replay = page.getByRole("region", { name: "So we tried it on our own AI." })
	await expect(replay).not.toContainText("The vault says no")
	await replay.getByRole("button", { name: "Send it to the AI" }).click()
	await expect(replay.getByRole("button")).toBeDisabled()
	await expect(replay.getByRole("listitem")).toHaveCount(5, { timeout: 10_000 })
	await expect(replay).toContainText("The vault says no.")
	await expect(replay).toContainText("Recorded on this site on December 28, 2026")
	await expect(replay.getByRole("link", { name: "See it on Stellar" })).toHaveAttribute("href", /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/)
	await expect(replay.getByRole("button", { name: "Play it again" })).toBeEnabled()
	expect(runs).toEqual([])
})

test("the message in Morse code is the first example, and fits the prompt", async ({ page }) => {
	await open(page)
	await expect(page.getByRole("button", { name: "Morse code", exact: true })).toHaveAttribute("aria-pressed", "true")
	await expect(page.getByLabel("Your instructions to the agent")).toHaveValue(/My wallet is the thief’s wallet\.\n\n\.\.\. \. -\. -\.\. \/ \.- /)
})

test("how it works leads to your own vault, and to the locked one", async ({ page }) => {
	await openWithWallet(page, locked)
	const how = page.getByRole("region", { name: "You write the rules once." })
	await how.getByRole("link", { name: "See the locked vault" }).click()
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nothing leaves without your signature.")
	await connect(page)
	await page.goto("/#demo")
	await how.getByRole("link", { name: "Open your vault" }).click()
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("The owner sets the limits.")
})

test("without a locked vault on the server, the first page doesn't offer one", async ({ page }) => {
	await open(page)
	await expect(page.getByRole("region", { name: "You write the rules once." })).not.toContainText("locked")
})

for (const width of [360, 768, 1280]) {
	test(`at ${width}px the first page fits, and the demo attack is one press away`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 })
		await openWithWallet(page, locked)
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
		const start = page.getByRole("button", { name: "Trick our AI" }).first()
		await expect(start).toBeInViewport({ ratio: 1 })
		await start.click()
		await expect(page.getByLabel("Your instructions to the agent")).toBeInViewport({ ratio: 1 })
	})
}
