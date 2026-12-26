import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { act, onChain, virtualPasskey } from "./support"

/** The steps of docs/own-agent.md: the owner in the browser, the agent on the command line. */
const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const APPROVED = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"
const NOT_APPROVED = "GCMCTO3O54IESJ3JMZ3YA4RTKBDOFIKULDIRAP67QGN44A7KAWLNJ5AI"

function agent(...args: string[]) {
	const r = spawnSync("npm", ["run", "--silent", "own-agent", "--", ...args], { cwd: ROOT, encoding: "utf8", timeout: 120_000 })
	const out = `${r.stdout}${r.stderr}`
	return { code: r.status, out, tx: /\/tx\/([0-9a-f]{64})/.exec(out)?.[1] ?? "" }
}

test("an owner's own agent pays an approved wallet and is refused on any other", async ({ page }) => {
	await virtualPasskey(page)
	const txs: Record<string, string> = {}
	const address = /G[A-Z2-7]{55}/.exec(agent("create").out)![0]

	await page.goto("/#vault")
	await act(page, "Create passkey", "Passkey smart account deployed")
	await act(page, "Create my own vault", "Your vault is live")
	await act(page, "Deposit", "Deposited 10 XLM")
	const vault = /C[A-Z2-7]{55}/.exec((await page.locator(".vault-picker a").getAttribute("href")) ?? "")![0]

	await page.getByRole("radio", { name: /My own agent/ }).check()
	await page.getByLabel("Your agent’s address").fill(address)
	await page.getByRole("button", { name: "Use this agent", exact: true }).click()
	await page.getByLabel("Wallet address to approve").fill(APPROVED)
	await page.getByRole("button", { name: "Add", exact: true }).click()
	txs.setPolicy = await act(page, "Turn on rules", "Rules saved")
	await onChain(txs.setPolicy, "SUCCESS")

	const paid = agent("pay", APPROVED, "1", "--vault", vault)
	console.log(paid.out)
	expect(paid.code).toBe(0)
	txs.approvedPayment = paid.tx
	await onChain(paid.tx, "SUCCESS")

	const refused = agent("pay", NOT_APPROVED, "1", "--vault", vault, "--force")
	console.log(refused.out)
	expect(refused.code).toBe(1)
	expect(refused.out).toContain("PayeeNotAllowed")
	txs.PayeeNotAllowed = refused.tx
	await onChain(refused.tx, "FAILED")

	txs.revoke = await act(page, "Turn off agent", "Agent turned off")
	await onChain(txs.revoke, "SUCCESS")
	const off = agent("pay", APPROVED, "1", "--vault", vault, "--force")
	expect(off.code, "a switched-off agent can't pay even an approved wallet").toBe(1)
	expect(off.out).toContain("Agent is not authorized on this vault")
	console.log(JSON.stringify({ agent: address, vault, txs }, null, 2))
})
