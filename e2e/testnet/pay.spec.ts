import { Keypair } from "@stellar/stellar-sdk"
import { expect, test, type Page } from "@playwright/test"
import { act, balance, connectWallet, copyVaultAddress, onChain, order, testnet, testWallet, xlm } from "./support"

/** The everyday job, for real: an owner saves people by name, the agent pays them, and strangers get nothing. */
const press = (page: Page, name: string) => () => page.getByRole("button", { name, exact: true }).click()
const write = (page: Page, text: string) => async () => {
	await page.getByLabel("Tell your agent who to pay").fill(text)
	await page.getByRole("button", { name: "Pay", exact: true }).click()
}
async function picture(page: Page, name: string) {
	if (!process.env.E2E_PICTURES) return
	for (const [size, width, height] of [["phone", 390, 844], ["desktop", 1280, 800]] as const) {
		await page.setViewportSize({ width, height })
		await page.evaluate(() => scrollTo(0, 0))
		await page.screenshot({ path: `${process.env.E2E_PICTURES}/pay-${name}-${size}.png`, fullPage: true })
	}
}

test("on the demo vault, one press pays the shop and one press shows a stranger refused", async ({ page }) => {
	const server = process.env.E2E_SERVER_URL ?? (process.env.E2E_FRESH_COPY ? "http://localhost:4021" : "")
	const { demoVault, attacker } = (await (await page.request.get(`${server}/api/config`)).json()) as { demoVault: string; attacker: string }
	await page.goto("/#pay")
	await picture(page, "demo")
	const before = await balance(demoVault)

	const shop = await order(page, press(page, "Pay the demo shop 1 XLM"))
	expect(shop.says).toContain("Demo shop got 1 XLM")
	await onChain(shop.paid, "SUCCESS")
	expect(await balance(demoVault)).toBe(before - xlm(1))
	await picture(page, "demo-paid")

	const stranger = await order(page, press(page, "Try to pay a stranger 1 XLM"))
	expect(stranger.says).toContain("isn’t on the approved list")
	expect(stranger.says).toContain("See it on Stellar")
	await onChain(stranger.refused, "FAILED")
	expect(await balance(demoVault)).toBe(before - xlm(1))
	await picture(page, "demo-refused")
	console.log(`TX demo paid ${shop.paid} refused ${stranger.refused} stranger ${attacker}`)
})

test("an owner saves Ada by name, the agent pays her, and nobody else", async ({ page }) => {
	const key = await testWallet(page)
	const [ada, ben] = [Keypair.random().publicKey(), Keypair.random().publicKey()]
	await testnet.fundAddress(ada)
	const adaHad = await balance(ada)

	await connectWallet(page, key)
	await act(page, "Friendbot", "Funded with 10 000 testnet XLM")
	await act(page, "Create my own vault", "Your vault is live")
	const vault = await copyVaultAddress(page)
	await act(page, "Deposit", "Deposited 10 XLM")

	await page.goto("/#pay")
	await expect(page.getByText("Your agent can’t pay anyone yet")).toBeVisible()
	const add = async (name: string, address: string) => {
		await page.getByRole("button", { name: "Add a person or shop" }).click()
		await page.getByLabel("Name", { exact: true }).fill(name)
		await page.getByLabel("Their Stellar address").fill(address)
		await onChain(await act(page, "Approve", `${name} can be paid now`), "SUCCESS")
	}
	await add("Ada", ada)
	await expect(page.getByText("Your agent can still spend 5 XLM")).toBeVisible()

	const paid = await order(page, write(page, "Pay Ada 2 XLM"))
	expect(paid.says).toContain("Ada got 2 XLM")
	await onChain(paid.paid, "SUCCESS")
	expect(await balance(ada)).toBe(adaHad + xlm(2))
	expect(await balance(vault)).toBe(xlm(8))
	await picture(page, "own-paid")

	const over = await order(page, write(page, "Pay Ada 4 XLM"))
	expect(over.says).toContain("more than your agent may still spend")
	const stranger = await order(page, press(page, "Try to pay a stranger 1 XLM"))
	expect(stranger.says).toContain("isn’t on the approved list")
	await onChain(stranger.refused, "FAILED")
	const unknown = await order(page, write(page, "Pay Chidi 1 XLM"))
	expect(unknown.says).toContain("Chidi isn’t on your list")
	const unclear = await order(page, write(page, "Pay Ada"))
	expect(unclear.says).toContain("Your agent asks")
	expect(await balance(vault), "none of those took anything").toBe(xlm(8))
	await picture(page, "own-asks")

	// Nobody has opened an account at Ben's address yet. Whatever Stellar makes of that, the page must say it right.
	await add("Ben", ben)
	const first = await order(page, write(page, "Pay Ben 1 XLM"))
	const got = await balance(ben).catch(() => 0n)
	expect(first.says).toContain(got === xlm(1) ? "Ben got 1 XLM" : "Ben has no open Stellar account")
	expect(await balance(vault)).toBe(xlm(8) - got)

	await page.getByRole("button", { name: "Edit", exact: true }).click()
	await page.getByRole("listitem").filter({ hasText: "Ada" }).getByRole("button", { name: "Remove" }).click()
	await expect(page.locator(".toast").last()).toContainText("Ada can’t be paid any more")
	const gone = await order(page, write(page, `Pay ${ada} 1 XLM`))
	expect(gone.says).toContain("isn’t on the approved list")
	await onChain(gone.refused, "FAILED")
	expect(await balance(ada)).toBe(adaHad + xlm(2))
	console.log(`TX owner vault ${vault} paid ${paid.paid} refused ${stranger.refused} new wallet got ${got}`)
})
