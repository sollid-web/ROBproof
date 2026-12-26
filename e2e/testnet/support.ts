import { rpc } from "@stellar/stellar-sdk"
import { expect, type Page } from "@playwright/test"

export const testnet = new rpc.Server("https://soroban-testnet.stellar.org")

export async function onChain(hash: string, status: "SUCCESS" | "FAILED") {
	expect(hash).toMatch(/^[0-9a-f]{64}$/)
	const tx = await testnet.pollTransaction(hash, { attempts: 20, sleepStrategy: () => 1000 })
	expect(tx.status).toBe(status)
}

/** Clicks, waits for the app's answer and returns the transaction it links to. */
export async function act(page: Page, button: string, success: string) {
	await page.getByRole("button", { name: button, exact: true }).click()
	const toast = page.locator(".toast").last()
	await expect(toast).toBeVisible()
	expect(await toast.innerText()).toContain(success)
	await expect(toast).toHaveClass(/toast-ok/)
	const link = toast.getByRole("link")
	const hash = (await link.count()) ? ((await link.getAttribute("title")) ?? "") : ""
	await toast.getByRole("button", { name: "Dismiss" }).click()
	return hash
}

/** A software passkey: it stands in for the device's own screen lock and approves every prompt. */
export async function virtualPasskey(page: Page) {
	const cdp = await page.context().newCDPSession(page)
	await cdp.send("WebAuthn.enable")
	await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
	})
	return cdp
}
