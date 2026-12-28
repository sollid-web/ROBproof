import { expect, test, type Browser, type Page } from "@playwright/test"
import { config, connect, LOCKED, openWithWallet, OWN_VAULT, OWNER, POLICY, SHOP, signedPayment, THIEF, TX, xlm } from "./support"

/** Sign in with phone: two browsers, one as the computer and one as the phone. The real relay has its own tests (server/test/phone-link.test.ts). */
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const heading = (page: Page) => page.getByRole("heading", { level: 1 })

type Relay = { linked: boolean; refused: boolean; ended: boolean; ask: { n: number; action: string; state: string; answer?: unknown } | null; sent: string[]; asked: number }
/** Stands in for the server between them. */
async function relay(...pages: Page[]) {
	const s: Relay = { linked: false, refused: false, ended: false, ask: null, sent: [], asked: 0 }
	const id = "test-link-0123456789-abcdef"
	for (const page of pages) {
		await page.route(/\/api\/phone/, (r) => {
			const req = r.request()
			const path = new URL(req.url()).pathname.replace("/api/phone", "").replace(`/${id}`, "")
			const say = (json: object, status = 200) => r.fulfill({ status, json })
			if (s.ended) return say({ error: "The link between your computer and your phone has ended. Please sign in again." }, 404)
			if (req.method() === "GET") {
				if (path === "/code") return s.linked || s.refused ? say({ error: "This code was already used. Get a new one on your computer." }, 410) : say({ code: "4821" })
				if (req.headers().authorization === "Bearer phone") return say({ ask: s.ask?.state === "asked" ? { n: s.ask.n, action: s.ask.action } : null })
				if (s.refused) return say({ status: "refused" })
				if (!s.linked) return say({ status: "waiting" })
				return say({ status: "linked", address: OWNER, pass: { token: "p", until: Date.now() + 3e6 }, phoneAwake: true, ask: s.ask && { n: s.ask.n, state: s.ask.state, answer: s.ask.answer } })
			}
			const body = req.postDataJSON() as { action?: string }
			s.sent.push(path)
			if (path === "") return say({ id, key: "computer", code: "4821", expires_in: 300 })
			if (path === "/approve") return (s.linked = true), say({ key: "phone" })
			if (path === "/refuse") return (s.refused = true), say({})
			if (path === "/end") return (s.ended = true), say({})
			if (path === "/asks") return (s.ask = { n: ++s.asked, action: body.action!, state: "asked" }), say({ n: s.asked })
			if (path.endsWith("/drop")) return (s.ask = null), say({ dropped: true })
			if (path.endsWith("/claim")) return s.ask?.state === "asked" ? ((s.ask.state = "signing"), say({})) : say({ error: "Your computer took that request back. Nothing was signed." }, 409)
			if (path.endsWith("/answer")) return Object.assign(s.ask!, { state: "answered", answer: body }), say({})
			return r.abort()
		})
	}
	return { s, url: `/#phone=${id}` }
}

const MINE = { owner: THIEF, owners: { [OWN_VAULT]: OWNER }, mine: [OWN_VAULT], locked: { owner: OWNER, payments: [signedPayment(1n)] }, found: [LOCKED] }
async function pair(page: Page, browser: Browser) {
	const phone = await (await browser.newContext({ viewport: { width: 390, height: 780 } })).newPage()
	const pc = await openWithWallet(page, MINE)
	const key = await openWithWallet(phone, MINE)
	const link = await relay(page, phone)
	return { phone, pc, key, ...link }
}
async function scan(page: Page) {
	await button(page, "Connect").click()
	const sheet = page.getByRole("dialog")
	await sheet.getByRole("button", { name: "Sign in" }).click()
	await sheet.getByRole("button", { name: "On my phone" }).click()
	await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible()
}
async function signIn(page: Page, phone: Page, url: string) {
	await scan(page)
	await phone.goto(url)
	await expect(phone.locator(".phone-code")).toHaveText("4821")
	await button(phone, "Yes, use my passkey").click()
	await button(phone, "Yes, sign in on the computer").click()
	await expect(heading(phone)).toHaveText("You’re signed in on your computer")
	await expect(page.locator(".toast-ok").last()).toContainText("Signed in with your phone")
	await expect(page.locator(".vault-picker")).toContainText("Your vault")
}

test("the phone signs the computer in, and the computer's own passkey is never asked for", async ({ page, browser }) => {
	const { phone, pc, key, url } = await pair(page, browser)
	await signIn(page, phone, url)
	expect(await pc.calls("signInPasskey")).toHaveLength(0)
	expect(await key.calls("signInPasskey")).toHaveLength(1)
	expect(await key.calls("createPasskey")).toHaveLength(0)
	expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
})

test("the computer shows the same number as the phone", async ({ page, browser }) => {
	await pair(page, browser)
	await scan(page)
	await expect(page.locator(".phone-code")).toHaveText("4821")
	await expect(page.locator(".phone-code")).toHaveCSS("font-size", "40px")
	if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/qr.png` })
	expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
})

test("a deposit asked on the computer is shown, approved and signed on the phone", async ({ page, browser }) => {
	const { phone, pc, key, url } = await pair(page, browser)
	await signIn(page, phone, url)
	await page.getByLabel("Fund vault (XLM)").fill("2.5")
	await button(page, "Deposit").click()
	await expect(page.getByRole("heading", { name: "Approve on your phone" })).toBeVisible()
	await expect(heading(phone)).toHaveText("Move 2.5 XLM into your vault")
	await button(phone, "Approve").click()
	await expect(page.locator(".toast-ok").last()).toContainText("Deposited 2.5 XLM")
	expect(await key.calls("fund")).toEqual([[OWN_VAULT, 2.5]])
	expect(await pc.calls("fund")).toHaveLength(0)
	await expect(phone.getByRole("status").first()).toContainText("Done")
})

test("the phone shows the whole wallet when rules are saved", async ({ page, browser }) => {
	const { phone, key, url } = await pair(page, browser)
	await signIn(page, phone, url)
	await button(page, "Save limits").click()
	await expect(heading(phone)).toHaveText("Save rules for the RobProof agent")
	await expect(phone.locator("main")).toContainText("It may spend 5 XLM in all.")
	await expect(phone.locator("main")).toContainText("It must wait 10 seconds between payments.")
	await expect(phone.locator("main")).toContainText(SHOP)
	// The owner compares the whole address, so none of it may run off the screen.
	expect(await phone.locator(".phone-wallets li").evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth)).toBe(true)
	if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/approve.png` })
	await button(phone, "Approve").click()
	await expect(page.locator(".toast-ok").last()).toContainText("Rules saved")
	expect((await key.calls("set_policy"))[0]!.slice(0, 3)).toEqual([OWN_VAULT, "set_policy", { agent: config(true).agent, max_spend: `${POLICY.max_spend}n`, cooldown_ms: "10000n", payees: [SHOP] }])
})

test("refusing on the phone sends nothing and is not shown as an error", async ({ page, browser }) => {
	const { phone, key, url } = await pair(page, browser)
	await signIn(page, phone, url)
	await button(page, "Withdraw").click()
	await expect(heading(phone)).toHaveText("Take 1 XLM out of your vault")
	await button(phone, "Refuse").click()
	await expect(page.locator(".toast-info").last()).toContainText("Cancelled")
	await expect(page.locator(".toast-error")).toHaveCount(0)
	expect(await key.calls("withdraw")).toHaveLength(0)
})

test("cancelling on the computer takes the request off the phone", async ({ page, browser }) => {
	const { phone, key, url } = await pair(page, browser)
	await signIn(page, phone, url)
	await button(page, "Withdraw").click()
	await expect(button(phone, "Approve")).toBeVisible()
	await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()
	await expect(page.locator(".toast-info").last()).toContainText("Cancelled")
	await expect(heading(phone)).toHaveText("You’re signed in on your computer")
	expect(await key.calls("withdraw")).toHaveLength(0)
})

test("a phone whose signature fails tells the computer why", async ({ page, browser }) => {
	const { phone, key, url } = await pair(page, browser)
	await signIn(page, phone, url)
	await key.set({ fail: { withdraw: "HostError: Error(Contract, #10)" } })
	await button(page, "Withdraw").click()
	await button(phone, "Approve").click()
	await expect(page.locator(".toast-error").last()).toContainText("There isn’t enough money for that")
})

/** The computer may be infected or not the owner's at all, so the phone must not take its word for anything. */
const VAULT_ARGS = { vault: OWN_VAULT }
const FORBIDDEN: Record<string, object> = {
	"a withdrawal to someone else": { do: "withdraw", ...VAULT_ARGS, args: { token: config(true).token, to: THIEF, amount: { $n: "10000000" } } },
	"a withdrawal of an unknown token": { do: "withdraw", ...VAULT_ARGS, args: { token: LOCKED, to: OWNER, amount: { $n: "10000000" } } },
	"handing over the vault": { do: "transfer_ownership", ...VAULT_ARGS, args: { new_owner: THIEF } },
	"a deposit into a vault that isn't theirs": { do: "fund", vault: config(true).demoVault, args: { amount: { $n: "10000000" } } },
	"a deposit into something that only claims to be theirs": { do: "fund", vault: config(true).quoteToken, args: { amount: { $n: "10000000" } } },
	"a negative amount": { do: "fund", ...VAULT_ARGS, args: { amount: { $n: "-5" } } },
	"a payment signed on the wrong kind of vault": { do: "sign_payment", ...VAULT_ARGS, args: {} },
	"nonsense": { hello: 1 },
}
test("the phone refuses what a computer must never ask", async ({ page, browser }) => {
	test.setTimeout(90_000)
	const { phone, key, s, url } = await pair(page, browser)
	key.chain.owners![config(true).quoteToken] = OWNER
	await signIn(page, phone, url)
	for (const [what, ask] of Object.entries(FORBIDDEN)) {
		s.ask = { n: ++s.asked, action: JSON.stringify(ask), state: "asked" }
		await expect(heading(phone), what).toHaveText("This can’t be approved")
		await expect(button(phone, "Approve"), what).toHaveCount(0)
		await button(phone, "Refuse").click()
		await expect(heading(phone), what).toHaveText("You’re signed in on your computer")
	}
	for (const call of ["fund", "withdraw", "transfer_ownership", "sign_payment"]) expect(await key.calls(call)).toHaveLength(0)
})

test("a payment is signed on the phone with exactly the terms it showed", async ({ page, browser }) => {
	const { phone, key, s, url } = await pair(page, browser)
	await signIn(page, phone, url)
	const n = (x: bigint) => ({ $n: String(x) })
	const args = { agent: config(true).agent, to: SHOP, amount: n(xlm(1.25)), note: "weekly report", expires_at: n(1_900_000_000n), uses: 3, every_s: n(604_800n), extra: "ignored" }
	s.ask = { n: ++s.asked, action: JSON.stringify({ do: "sign_payment", vault: LOCKED, args }), state: "asked" }
	await expect(heading(phone)).toHaveText("Sign a payment")
	for (const text of ["1.25 XLM to", "up to 3 times", "3.75 XLM in all", "For: weekly report", SHOP]) await expect(phone.locator("main")).toContainText(text)
	await button(phone, "Approve").click()
	await expect.poll(() => s.ask?.answer).toEqual({ ok: true, hash: TX })
	expect(await key.calls("sign_payment")).toEqual([[LOCKED, "sign_payment", { agent: config(true).agent, to: SHOP, amount: "12500000n", note: "weekly report", expires_at: "1900000000n", uses: 3, every_s: "604800n" }, "01"]])
})

test("pressing No on the phone signs nobody in", async ({ page, browser }) => {
	const { phone, url } = await pair(page, browser)
	await scan(page)
	await phone.goto(url)
	await button(phone, "No, stop").click()
	await expect(page.locator(".toast-info").last()).toContainText("Not signed in")
	await expect(button(page, "Connect")).toBeEnabled()
})

test("closing the QR code signs nobody in", async ({ page, browser }) => {
	await pair(page, browser)
	await scan(page)
	await page.keyboard.press("Escape")
	await expect(page.locator(".toast-info").last()).toContainText("Not signed in")
	await expect(page.locator(".toast-error")).toHaveCount(0)
})

test("closing the passkey prompt on the phone leaves the code usable", async ({ page, browser }) => {
	const { phone, key, url } = await pair(page, browser)
	await scan(page)
	await phone.goto(url)
	await key.set({ fail: { signInPasskey: "The operation either timed out or was not allowed" } })
	await button(phone, "Yes, use my passkey").click()
	await expect(phone.getByRole("alert")).toContainText("If this phone has no RobProof passkey")
	await key.set({ fail: {} })
	await button(phone, "Yes, use my passkey").click()
	await expect(button(phone, "Yes, sign in on the computer")).toBeVisible()
})

test("the computer stays signed in after a reload, and Disconnect ends it on the phone too", async ({ page, browser }) => {
	const { phone, url } = await pair(page, browser)
	await signIn(page, phone, url)
	await page.reload()
	await expect(button(page, "Disconnect")).toBeAttached()
	await page.goto("/#vault")
	await button(page, "Disconnect").click()
	await expect(heading(phone)).toHaveText("Signed out")
	await page.reload()
	await expect(button(page, "Connect")).toBeVisible()
})

test("a used or expired code says so", async ({ page, browser }) => {
	const { phone, s, url } = await pair(page, browser)
	s.linked = true
	await phone.goto(url)
	await expect(heading(phone)).toHaveText("This code can’t be used")
	await expect(phone.locator("main")).toContainText("already used")
	await expect(phone.getByRole("link", { name: "Open RobProof on this phone" })).toBeVisible()
})

test("a browser without passkeys says to use another one", async ({ page, browser }) => {
	const { phone, url } = await pair(page, browser)
	await phone.addInitScript(() => delete (window as { PublicKeyCredential?: unknown }).PublicKeyCredential)
	await phone.goto(url)
	await phone.reload()
	await expect(heading(phone)).toHaveText("Open this page in Chrome or Safari")
})

test("signing in on this device still works as before", async ({ page }) => {
	const wallet = await openWithWallet(page)
	await connect(page, "Sign in")
	expect(await wallet.calls("signInPasskey")).toHaveLength(1)
})
