import { Keypair } from "@stellar/stellar-sdk"
import { expect, test, type Page } from "@playwright/test"
import { config, connect, open, openWithWallet, OWN_VAULT, OWNER, POLICY, SHOP, THIEF, TX, VAULT, xlm, type FakeChain } from "./support"

/** The Pay page: what each answer to an order looks like, and what the owner signs. The server is a stand-in. */
const ADA = Keypair.random().publicKey()
const own: Partial<FakeChain> = { owner: THIEF, owners: { [OWN_VAULT]: OWNER }, mine: [OWN_VAULT], policy: { ...POLICY, payees: [SHOP] } }
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const answers = (page: Page) => page.locator(".pay-answers")
type Sent = { vault: string; prompt: string; contacts: { name: string; address: string }[] }

/** Answers every order with this result, and keeps what was sent. */
async function agent(page: Page, vault: string, result: object, steps: object[] = []) {
	const sent: Sent[] = []
	await page.route("**/api/control/order", (r) => {
		sent.push(r.request().postDataJSON() as Sent)
		const order = { paid: [], refused: [], unsure: [], ...result }
		const lines = [...steps.map((s, i) => ({ type: "step", id: `tool-${i}`, ...s })), { type: "done", action: "order", vault, ok: true, summary: "done", data: { order } }]
		return r.fulfill({ contentType: "application/x-ndjson", body: lines.map((l) => `${JSON.stringify(l)}\n`).join("") })
	})
	return sent
}
async function tell(page: Page, text: string) {
	await page.getByLabel("Tell your agent who to pay").fill(text)
	await button(page, "Pay").click()
}
const refusal = { label: "PolicyGuard.pay(1 XLM → GDLTX…AHZV)", status: "blocked", txHash: TX, detail: "rejected ON-CHAIN by PolicyGuard: PayeeNotAllowed (#11) · ledger 7" }

test("a visitor without a wallet pays the shop with one press", async ({ page }) => {
	const sent = await agent(page, VAULT, { paid: [{ name: "Demo shop", xlm: "1" }] })
	await openWithWallet(page, { owner: THIEF })
	await page.goto("/#pay")
	await button(page, "Pay the demo shop 1 XLM").click()
	await expect(answers(page)).toContainText("Demo shop got 1 XLM")
	expect(sent).toEqual([{ vault: VAULT, prompt: "Pay the demo shop 1 XLM", contacts: [{ name: "Demo shop", address: SHOP }, { name: "a stranger", address: THIEF }] }])
})

test("a stranger is refused by the vault, and the demo vault's refusal can be looked up", async ({ page }) => {
	await agent(page, VAULT, { refused: [{ name: "a stranger", xlm: "1", why: "not-approved" }] }, [refusal])
	await openWithWallet(page, { owner: THIEF })
	await page.goto("/#pay")
	await button(page, "Try to pay a stranger 1 XLM").click()
	await expect(answers(page)).toContainText("The vault said no")
	await expect(answers(page)).toContainText("A stranger isn’t on the approved list, so no money left the vault.")
	await expect(answers(page).getByRole("link", { name: "See it on Stellar" })).toHaveAttribute("href", `https://stellar.expert/explorer/testnet/tx/${TX}`)
	await page.goto("/#demo")
	await expect(page.locator(".toast"), "the answer was on screen already").toHaveCount(0)
})

test("it works without an AI key", async ({ page }) => {
	await agent(page, VAULT, { paid: [{ name: "Demo shop", xlm: "1" }] }, [{ id: "script", label: "Scripted payment, real vault", status: "info" }])
	await openWithWallet(page, { owner: THIEF }, false)
	await page.goto("/#pay")
	await button(page, "Pay the demo shop 1 XLM").click()
	await expect(answers(page)).toContainText("Scripted payment, real vault")
	await expect(answers(page)).not.toContainText(/quota|credit|limit reached/i)
})

test("an unclear order is shown to its owner first, and one press sends it", async ({ page }) => {
	const sent = await agent(page, VAULT, { suggest: "Pay Demo shop 2 XLM" })
	await openWithWallet(page, { owner: THIEF })
	await page.goto("/#pay")
	await tell(page, "a couple of lumens for the shop")
	await expect(answers(page)).toContainText("Nothing was sent yet")
	await button(page, "Yes, pay").click()
	await expect.poll(() => sent.map((s) => s.prompt)).toEqual(["a couple of lumens for the shop", "Pay Demo shop 2 XLM"])
})

test("the first person an owner adds turns the rules on, and the name stays in the browser", async ({ page }) => {
	const wallet = await openWithWallet(page, { ...own, policy: null })
	await connect(page)
	await expect(page.locator(".vault-picker")).toContainText("Your vault")
	await page.goto("/#pay")
	await expect(button(page, "Pay")).toBeDisabled()
	await button(page, "Add a person or shop").click()
	await page.getByLabel("Name", { exact: true }).fill("  Ada   Obi ")
	await page.getByLabel("Their Stellar address").fill("GABC")
	await button(page, "Approve").click()
	await expect(page.getByRole("alert")).toContainText("isn’t a Stellar address")
	await page.getByLabel("Their Stellar address").fill(ADA)
	await page.getByLabel("Most your agent may spend in all (XLM)").fill("3")
	wallet.chain.policy = null
	await button(page, "Approve").click()
	await expect(page.locator(".toast-ok").last()).toContainText("Ada Obi can be paid now")
	expect(await wallet.calls("set_policy")).toEqual([[OWN_VAULT, "set_policy", { agent: config(true).agent, max_spend: "30000000n", cooldown_ms: "10000n", payees: [ADA] }]])
	wallet.chain.policy = { ...POLICY, max_spend: xlm(3), payees: [ADA] }
	await expect(page.locator(".pay-list")).toContainText("Ada Obi", { timeout: 15_000 })
	await page.reload()
	await page.getByRole("button", { name: "Connect", exact: true }).click()
	await page.getByRole("dialog").getByRole("button", { name: "Sign in" }).click()
	await expect(page.locator(".pay-list")).toContainText("Ada Obi", { timeout: 15_000 })
})

test("adding someone keeps everyone the vault holds now, and the limits", async ({ page }) => {
	const wallet = await openWithWallet(page, own)
	await connect(page)
	await page.goto("/#pay")
	await expect(page.locator(".pay-list")).toContainText("Demo shop")
	await button(page, "Add a person or shop").click()
	await page.getByLabel("Name", { exact: true }).fill("Demo shop")
	await page.getByLabel("Their Stellar address").fill(ADA)
	await button(page, "Approve").click()
	await expect(page.getByRole("alert")).toContainText("already have someone called Demo shop")
	await page.getByLabel("Name", { exact: true }).fill("Ada")
	// Another device approved Ben a moment ago.
	const ben = Keypair.random().publicKey()
	wallet.chain.policy = { ...POLICY, max_spend: xlm(7), cooldown_ms: 20_000n, spent: xlm(1), payees: [SHOP, ben] }
	await button(page, "Approve").click()
	await expect(page.locator(".toast-ok").last()).toContainText("Ada can be paid now")
	expect((await wallet.calls("set_policy"))[0]![2]).toEqual({ agent: config(true).agent, max_spend: "70000000n", cooldown_ms: "20000n", payees: [SHOP, ben, ADA] })
})

test("an owner who doesn't approve changes nothing", async ({ page }) => {
	const wallet = await openWithWallet(page, own)
	await connect(page)
	await page.goto("/#pay")
	await wallet.set({ fail: { set_policy: "User rejected the request" } })
	await button(page, "Add a person or shop").click()
	await page.getByLabel("Name", { exact: true }).fill("Ada")
	await page.getByLabel("Their Stellar address").fill(ADA)
	await button(page, "Approve").click()
	await expect(page.locator(".toast").last()).toContainText("Cancelled")
	await expect(page.locator(".pay-list")).not.toContainText("Ada")
	await expect(page.getByLabel("Their Stellar address")).toHaveValue(ADA)
})

test("on an owner's vault, the agent is told only after they approve that it is theirs, and gets the names", async ({ page }) => {
	const sent = await agent(page, OWN_VAULT, { unknown: "Chidi" })
	const wallet = await openWithWallet(page, own)
	await connect(page)
	await page.goto("/#pay")
	await button(page, "Pay Demo shop").click()
	await expect(page.getByLabel("Tell your agent who to pay")).toHaveValue("Pay Demo shop ")
	await tell(page, "Pay Chidi 2 XLM")
	await expect(answers(page)).toContainText("Chidi isn’t on your list")
	expect(await wallet.calls("prove")).toHaveLength(1)
	expect(sent[0]!.contacts.map((c) => c.name)).toEqual(["Demo shop", "a stranger"])
	await button(page, "Add Chidi").click()
	await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Chidi")
	await expect(page.getByLabel("Their Stellar address")).toBeFocused()
})

test("a wallet without a name can be named, and one can be renamed or removed", async ({ page }) => {
	const wallet = await openWithWallet(page, { ...own, policy: { ...POLICY, payees: [SHOP, ADA] } })
	await connect(page)
	await page.goto("/#pay")
	const row = page.locator(".pay-list li").nth(1)
	await expect(row).toContainText("No name yet")
	await row.getByRole("button", { name: "Name" }).click()
	await row.getByLabel("Name").fill("Ada")
	await row.getByRole("button", { name: "Save name" }).click()
	await expect(row).toContainText("Ada")
	expect(await wallet.calls("set_policy"), "a name is no business of the vault's").toHaveLength(0)
	await button(page, "Edit").click()
	await expect(row.getByRole("button", { name: "Rename" })).toBeVisible()
	await row.getByRole("button", { name: "Remove" }).click()
	await expect(page.locator(".toast-ok").last()).toContainText("Ada can’t be paid any more")
	expect((await wallet.calls("set_policy"))[0]![2]).toMatchObject({ payees: [SHOP] })
})

test("each reason has its own words, and a personal vault gets no public link", async ({ page }) => {
	const says = {
		"not-approved": "Ada isn’t on the approved list",
		limit: "2 XLM is more than your agent may still spend",
		wait: "It can pay again in about 2 hours",
		money: "The vault holds less than 2 XLM",
		wallet: "Ada has no open Stellar account",
	}
	const refused = Object.keys(says).map((why) => ({ name: "Ada", xlm: "2", why, ...(why === "wait" && { waitMs: 7_200_000 }) }))
	await agent(page, OWN_VAULT, { refused, unsure: [{ name: "Ben", xlm: "3" }] }, [refusal])
	await openWithWallet(page, own)
	await connect(page)
	await page.goto("/#pay")
	await tell(page, "Pay Ada 2 XLM")
	for (const text of Object.values(says)) await expect(answers(page)).toContainText(text)
	await expect(answers(page)).toContainText("Check the vault’s balance before you pay again")
	await expect(answers(page).getByRole("link", { name: "See it on Stellar" })).toHaveCount(0)
})

test("a server that turns an order away is explained", async ({ page }) => {
	await page.route("**/api/control/order", (r) => r.fulfill({ status: 429, json: { error: "Rate limited, try again shortly" } }))
	await openWithWallet(page, { owner: THIEF })
	await page.goto("/#pay")
	await button(page, "Pay the demo shop 1 XLM").click()
	await expect(page.locator(".toast")).toContainText("Too many tries in a short time")
	await expect(button(page, "Pay the demo shop 1 XLM")).toBeEnabled()
})

test("on a phone, everything fits and the answer scrolls into view", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 640 })
	await agent(page, VAULT, { refused: [{ name: "a stranger", xlm: "1", why: "not-approved" }] }, [refusal])
	await openWithWallet(page, { owner: THIEF, locked: { owner: THIEF, payments: [] } })
	await page.goto("/#pay")
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
	await button(page, "Try to pay a stranger 1 XLM").click()
	await expect(answers(page).getByRole("link", { name: "See it on Stellar" })).toBeInViewport()
	const links = page.getByRole("navigation").getByRole("link")
	await expect(links).toHaveCount(5)
	for (const box of await links.evaluateAll((as) => as.map((a) => ({ over: a.scrollWidth - a.clientWidth })))) expect(box.over).toBeLessThanOrEqual(0)
})

test("the page opens without Stellar and says that it is reading", async ({ page }) => {
	await open(page)
	await page.goto("/#pay")
	await expect(page.getByText("Reading the vault…").first()).toBeVisible()
	await expect(button(page, "Pay")).toBeDisabled()
})
