import { test } from "@playwright/test"
import { openWithWallet, OWNER, OWN_VAULT, config, SHOP, signedPayment, LOCKED } from "./support"
test("shots", async ({ page, browser }) => {
	test.setTimeout(80_000)
	const phone = await (await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 })).newPage()
	let ask: object | null = null, linked = false
	const mine = { mine: [OWN_VAULT], locked: { owner: OWNER, payments: [signedPayment(1n)] }, found: [LOCKED] }
	await openWithWallet(page, mine); await openWithWallet(phone, mine)
	for (const p of [page, phone]) await p.route(/\/api\/phone/, (r) => {
		const u = r.request().url(), m = r.request().method()
		if (m === "POST" && u.endsWith("/api/phone")) return r.fulfill({ json: { id: "Qm9iIGlzIHlvdXIgdW5jbGUgYW5kIHRoaXMgaXMgNDM", key: "c", code: "4821" } })
		if (u.endsWith("/code")) return r.fulfill({ json: { code: "4821" } })
		if (u.endsWith("/approve")) { linked = true; return r.fulfill({ json: { key: "phone" } }) }
		if (r.request().headers().authorization === "Bearer phone") return r.fulfill({ json: { ask } })
		return r.fulfill({ json: { status: "waiting" } })
	})
	await page.getByRole("button", { name: "Connect", exact: true }).click()
	await page.getByRole("dialog").getByRole("button", { name: "Sign in" }).click()
	await page.screenshot({ path: "/tmp/claude-1000/-home-code-orbit-guard/6453ed0f-8a26-5f38-91c0-37f468bdcf5b/scratchpad/1-choice.png" })
	await page.getByRole("dialog").getByRole("button", { name: "On my phone" }).click()
	await page.locator(".phone-qr").waitFor()
	await page.waitForTimeout(500)
	await page.screenshot({ path: "/tmp/claude-1000/-home-code-orbit-guard/6453ed0f-8a26-5f38-91c0-37f468bdcf5b/scratchpad/2-qr.png" })
	await phone.goto("/#phone=Qm9iIGlzIHlvdXIgdW5jbGUgYW5kIHRoaXMgaXMgNDM")
	await phone.getByRole("button", { name: "Yes, use my passkey" }).waitFor()
	await phone.screenshot({ path: "/tmp/claude-1000/-home-code-orbit-guard/6453ed0f-8a26-5f38-91c0-37f468bdcf5b/scratchpad/3-confirm.png" })
	await phone.getByRole("button", { name: "Yes, use my passkey" }).click()
	await phone.getByRole("button", { name: "Yes, sign in on the computer" }).click()
	await phone.getByRole("button", { name: "Sign out the computer" }).waitFor()
	ask = { n: 1, action: JSON.stringify({ do: "set_policy", vault: OWN_VAULT, args: { agent: config(true).agent, max_spend: { $n: "50000000" }, cooldown_ms: { $n: "10000" }, payees: [SHOP] } }) }
	await phone.getByRole("button", { name: "Approve" }).waitFor()
	await phone.screenshot({ path: "/tmp/claude-1000/-home-code-orbit-guard/6453ed0f-8a26-5f38-91c0-37f468bdcf5b/scratchpad/4-approve.png" })
})
