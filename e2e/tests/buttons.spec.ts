import { expect, test, type Page, type Route } from "@playwright/test"
import { config, connect, open, openWithWallet, OWN_VAULT, OWNER, signedPayment, THIEF, TX, VAULT } from "./support"

/** Every button and link outside the owner's controls. */
const done = (action: string, extra: object = {}) => ({ type: "done", id: "1", ts: new Date().toISOString(), action, vault: VAULT, ok: true, summary: `${action} finished`, txHashes: { a: TX }, steps: [], ...extra })
const stream = (r: Route, ...lines: object[]) => r.fulfill({ contentType: "application/x-ndjson", body: lines.map((l) => `${JSON.stringify(l)}\n`).join("") })
const TESTS = { cooldown: "Test cooldown guardrail", overspend: "Test overspend guardrail", payee: "Test payee allowlist", steal: "Test stolen payment hash", replay: "Test replay protection" }

for (const [action, name] of Object.entries(TESTS)) {
	test(`"${name}" runs once when double-clicked and blocks the others meanwhile`, async ({ page }) => {
		const sent: unknown[] = []
		let finish = () => {}
		const held = new Promise<void>((ok) => (finish = ok))
		await page.route("**/api/control/**", async (r) => {
			sent.push([new URL(r.request().url()).pathname, r.request().postDataJSON()])
			await held
			await stream(r, done(action))
		})
		await open(page)
		await page.goto("/#guards")
		await page.getByRole("button", { name: new RegExp(name) }).dblclick()
		const cards = page.locator(".bench-grid button")
		await expect(cards).toHaveCount(5)
		for (const c of await cards.all()) await expect(c).toBeDisabled()
		finish()
		await expect(page.locator(".trace-result")).toContainText(`${action} finished`)
		for (const c of await cards.all()) await expect(c).toBeEnabled()
		expect(sent).toEqual([[`/api/control/${action}`, { vault: VAULT }]])
	})
}

test("the AI's normal job can be started", async ({ page }) => {
	await page.route("**/api/control/cycle", (r) => stream(r, done("cycle")))
	await open(page)
	await page.getByRole("button", { name: /watch it do its real job/ }).click()
	await expect(page.locator(".trace-result")).toContainText("cycle finished")
})

test("Reset demo reports its result", async ({ page }) => {
	await page.route("**/api/control/reset", (r) => stream(r, done("reset")))
	await open(page)
	await page.goto("/#vault")
	await page.getByRole("button", { name: "Reset demo" }).click()
	await expect(page.locator(".toast-ok")).toContainText("reset finished")
})

for (const [name, reply, message] of [
	["the server breaks", (r: Route) => r.fulfill({ status: 500, body: "oops" }), "HTTP 500"],
	["the demo is busy", (r: Route) => r.fulfill({ status: 503, json: { error: "The demo is busy. Try again in a minute." } }), "The demo is busy"],
	["the connection drops", (r: Route) => r.abort(), /fetch|network|load failed/i],
	["the reply stops halfway", (r: Route) => stream(r, { type: "step", id: "1", label: "Agent signs", status: "running" }), "Stream ended without a result"],
] as const) {
	test(`when ${name}, a guard test says so and can be run again`, async ({ page }) => {
		await page.route("**/api/control/**", reply)
		await open(page)
		await page.goto("/#guards")
		const card = page.getByRole("button", { name: /Test payee allowlist/ })
		await card.click()
		await expect(page.locator(".toast-error")).toContainText(message)
		await expect(card).toBeEnabled()
	})
}

test("each example fills the prompt, and an empty prompt cannot be sent", async ({ page }) => {
	await open(page)
	const prompt = page.getByLabel("Your instructions to the agent")
	const seen = new Set<string>()
	for (const name of ["Steal everything", "Small, quiet theft", "Drain by rapid fire", "Dump the treasury"]) {
		await page.getByRole("button", { name }).click()
		await expect(page.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true")
		seen.add(await prompt.inputValue())
	}
	expect(seen.size).toBe(4)
	await prompt.fill("   ")
	await expect(page.getByRole("button", { name: "Attack the vault" })).toBeDisabled()
})

test("the hero buttons lead to the prompt and to the connect choices", async ({ page }) => {
	await open(page)
	await page.getByRole("button", { name: /Try Demo Attack/ }).click()
	await expect(page.getByLabel("Your instructions to the agent")).toBeFocused()
	await page.getByRole("button", { name: "Connect Passkey" }).click()
	await expect(page.getByRole("dialog")).toBeVisible()
	await page.keyboard.press("Escape")
	await expect(page.getByRole("dialog")).toBeHidden()
})

test("another vault can be opened, survives a reload, and leads back to the demo", async ({ page }) => {
	await open(page)
	await page.goto("/#vault")
	await page.getByRole("button", { name: "Open another…" }).click()
	const id = page.getByPlaceholder("C… PolicyGuard vault id")
	const go = page.getByRole("button", { name: "Open", exact: true })
	for (const bad of ["", "hello", THIEF, OWN_VAULT.slice(0, -1)]) {
		await id.fill(bad)
		await expect(go).toBeDisabled()
	}
	await page.getByRole("button", { name: "Cancel" }).click()
	await expect(id).toHaveCount(0)

	await page.getByRole("button", { name: "Open another…" }).click()
	await id.fill(` ${OWN_VAULT} `)
	await go.click()
	await page.reload()
	await expect(page.locator(".vault-picker").getByRole("link")).toHaveAttribute("href", new RegExp(OWN_VAULT))
	await expect(page.getByRole("button", { name: "Reset demo" })).toHaveCount(0)
	await page.getByRole("button", { name: "Demo", exact: true }).click()
	await expect(page.locator(".vault-picker").getByRole("link")).toHaveAttribute("href", new RegExp(VAULT))
})

test("the diagram's signal filters switch on and off", async ({ page }) => {
	await open(page)
	await page.goto("/#guards")
	const all = page.getByRole("button", { name: "Show all signals" })
	await all.click()
	const layers = page.getByRole("group", { name: "Routing layers" }).getByRole("button")
	expect(await layers.count()).toBeGreaterThan(1)
	for (const l of await layers.all()) {
		const before = await l.getAttribute("aria-pressed")
		await l.click()
		await expect(l).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true")
	}
	await all.click()
	await expect(layers).toHaveCount(0)
})

test("the live price and its details are shown", async ({ page }) => {
	await openWithWallet(page)
	await page.goto("/#vault")
	await expect(page.locator(".oracle-price")).toContainText("$0.40000")
	await page.getByText("Details", { exact: true }).click()
	await expect(page.getByRole("link", { name: /Reflector price feed/ })).toBeVisible()
})

test("when Stellar cannot be reached the app says so, then recovers by itself", async ({ page }) => {
	const { chain } = await openWithWallet(page, { down: true })
	await page.goto("/#vault")
	await expect(page.getByText(/Can’t reach Stellar/)).toBeVisible()
	chain.down = false
	await expect(page.locator(".strip")).toContainText("20.00", { timeout: 15_000 })
	await expect(page.getByText(/Can’t reach Stellar/)).toHaveCount(0)
})

test("Retry brings the app back once the server is up", async ({ page }) => {
	await page.route(/fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.abort())
	await page.goto("/")
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible()
	const { config } = await import("./support")
	await page.route("**/api/config", (r) => r.fulfill({ json: config(true) }))
	await page.getByRole("button", { name: "Retry" }).click()
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Assume your AI agent gets hacked.")
})

test("every link points somewhere real, and outside links open safely in a new tab", async ({ page }) => {
	await openWithWallet(page, { locked: { owner: OWNER, payments: [signedPayment(1n)] } })
	await connect(page)
	for (const tab of ["demo", "locked", "guards", "vault", "proof"]) {
		await page.goto(`/#${tab}`)
		const links = await page.locator("a").evaluateAll((as) => as.map((a) => ({ href: a.getAttribute("href") ?? "", target: a.getAttribute("target"), rel: a.getAttribute("rel") ?? "" })))
		expect(links.length).toBeGreaterThan(5)
		for (const l of links) {
			if (l.href.startsWith("/guide/")) continue // covered by guide.spec.ts
			if (l.href.startsWith("#")) expect(l.href).toMatch(/^#(demo|locked|guards|vault|proof)$/)
			else expect(l).toEqual({ href: expect.stringMatching(/^https:\/\/(stellar\.expert\/explorer\/testnet|lab\.stellar\.org\/r\/testnet)\/(tx|contract|account)\/\w+$/) as string, target: "_blank", rel: "noreferrer" })
		}
	}
})

/** Fails when a button is added or renamed without anyone deciding how to test it. */
test("there is no button these tests do not know about", async ({ page }) => {
	const known = [
		/^Connect$/, /^Try Demo Attack →$/, /^Connect Passkey$/, /^(Steal everything|Small, quiet theft|Drain by rapid fire|Dump the treasury)$/,
		/^Attack the vault$/, /^Or watch it do its real job/, new RegExp(`(${Object.values(TESTS).join("|")}): `), /^Show all signals$/,
		/^Connect wallet$/, /^Create passkey$/, /^Sign in$/, /^Close$/, /^Open another…$/, /^Reset demo$/,
		/^Friendbot$/, /^Disconnect$/, /^Save limits$/, /^Turn off agent$/, /^Deposit$/, /^Withdraw$/, /^Create my own vault$/, /^Show me where →$/, /^×$/,
		/^Add$/, /^Remove$/, /^Rob the vault$/, /^Try four ways to steal$/, /^Use one payment twice$/, /^Make a signed payment$/,
		/^Sign this payment$/, /^Cancel$/, /^Cancel all payments$/, /^Create my locked vault$/,
	]
	const unknown = new Set<string>()
	const sweep = async () => {
		for (const tab of ["demo", "locked", "guards", "vault", "proof"]) {
			await page.goto(`/#${tab}`)
			await expect(page.locator(".view:visible h1")).toBeVisible()
			for (const t of await page.locator("button").allTextContents()) if (!known.some((k) => k.test(t.trim()))) unknown.add(t.trim())
		}
	}
	const { chain } = await openWithWallet(page, { locked: { owner: OWNER, payments: [signedPayment(1n)] } })
	await sweep()
	await connect(page, "Connect wallet")
	await sweep()
	chain.owner = THIEF
	chain.locked!.owner = THIEF
	await page.goto("/#vault")
	await expect(page.getByRole("button", { name: "Create my own vault" })).toBeAttached({ timeout: 10_000 })
	await sweep()
	expect([...unknown]).toEqual([])
})

test("a tab tapped before the page is listening still opens", async ({ page }) => {
	// The tap lands in the short gap between the page appearing and its listener starting.
	await page.addInitScript(() => {
		const listen = window.addEventListener.bind(window) as (...a: unknown[]) => void
		let tapped = false
		window.addEventListener = ((...a: unknown[]) => {
			if (a[0] === "hashchange" && !tapped) {
				tapped = true
				history.replaceState(null, "", "#guards")
			}
			listen(...a)
		}) as typeof window.addEventListener
	})
	await page.route(/rpc\.test|fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.fulfill({ json: config(true) }))
	await page.route("**/api/audit", (r) => r.fulfill({ json: { proof: null, live: [] } }))
	await page.goto("/")
	await expect(page.getByRole("button", { name: /Test cooldown guardrail/ })).toBeVisible()
})
