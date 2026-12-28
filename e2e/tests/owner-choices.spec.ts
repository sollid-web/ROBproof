import { expect, test } from "@playwright/test"
import { checkAgent, savedAgent, saveAgent } from "../../app/src/lib/agents"
import { checkPayee, MAX_PAYEES, samePayees } from "../../app/src/lib/payees"
import { plainDetail, plainLabel, plainSummary, refusedOnChain } from "../../app/src/lib/plain"

/** What an owner may choose: approved wallets and their own agent. Plus what a run says on screen. */
const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM"
const OTHER_VAULT = "CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL"
const SHOP = "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B"
const WALLET = "GCMCTO3O54IESJ3JMZ3YA4RTKBDOFIKULDIRAP67QGN44A7KAWLNJ5AI"
const OWNER = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"
const AGENT = "GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7"
const SECRET = "S" + "A".repeat(55)
const TX = "ab".repeat(32)

test.describe("approved wallets", () => {
	test("a wallet or a contract can be added, and spaces around it don't matter", () => {
		expect(checkPayee(` ${WALLET}\n`, [SHOP], VAULT)).toEqual({ address: WALLET })
		expect(checkPayee(OTHER_VAULT, [SHOP], VAULT)).toEqual({ address: OTHER_VAULT })
	})
	test("a mistyped address is refused", () => {
		expect(checkPayee(WALLET.slice(0, -1) + "J", [], VAULT)).toHaveProperty("error")
		expect(checkPayee("", [], VAULT)).toHaveProperty("error")
	})
	test("a secret key is refused with a warning, never repeated back", () => {
		const { error } = checkPayee(SECRET, [], VAULT) as { error: string }
		expect(error).toContain("secret key")
		expect(error).not.toContain(SECRET)
	})
	test("the same wallet, or the vault itself, can't be added", () => {
		expect(checkPayee(SHOP, [SHOP], VAULT)).toEqual({ error: "That wallet is already on the list." })
		expect(checkPayee(VAULT, [], VAULT)).toHaveProperty("error")
	})
	test("the list stops at the contract's own maximum", () => {
		const full = Array.from({ length: MAX_PAYEES }, (_, i) => `wallet ${i}`)
		expect(MAX_PAYEES).toBe(16)
		expect(checkPayee(WALLET, full, VAULT)).toHaveProperty("error")
		expect(checkPayee(WALLET, full.slice(1), VAULT)).toEqual({ address: WALLET })
	})
	test("a list counts as changed by what is on it, not by its order", () => {
		expect(samePayees([SHOP, WALLET], [WALLET, SHOP])).toBe(true)
		expect(samePayees([SHOP], [SHOP, WALLET])).toBe(false)
		expect(samePayees([SHOP], [WALLET])).toBe(false)
	})
})

test.describe("the owner's own agent", () => {
	test("an agent's public address is accepted", () => {
		expect(checkAgent(` ${WALLET} `, OWNER)).toEqual({ address: WALLET })
	})
	test("the owner's own wallet can't be the agent: a hijacked agent could then change the rules", () => {
		expect(checkAgent(OWNER, OWNER)).toHaveProperty("error")
	})
	test("secret keys, contracts and typos are refused", () => {
		expect((checkAgent(SECRET, OWNER) as { error: string }).error).toContain("secret key")
		expect(checkAgent(OTHER_VAULT, OWNER)).toHaveProperty("error")
		expect(checkAgent("my agent", OWNER)).toHaveProperty("error")
	})
	test("each vault remembers its own agent, and the demo agent is the default", () => {
		const data = new Map<string, string>()
		const store = {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
			removeItem: (k: string) => void data.delete(k),
		}
		expect(savedAgent(VAULT, AGENT, store)).toBe(AGENT)
		saveAgent(VAULT, WALLET, AGENT, store)
		expect(savedAgent(VAULT, AGENT, store)).toBe(WALLET)
		expect(savedAgent(OTHER_VAULT, AGENT, store)).toBe(AGENT)
		saveAgent(VAULT, AGENT, AGENT, store)
		expect(data.size).toBe(0)
	})
	test("a damaged saved address falls back to the demo agent", () => {
		expect(savedAgent(VAULT, AGENT, { getItem: () => "nonsense", setItem: () => {}, removeItem: () => {} })).toBe(AGENT)
	})
})

test.describe("what a run says on screen", () => {
	const step = (status: "ok" | "blocked" | "info", detail: string, txHash?: string) => ({ id: "1", label: "", status, detail, txHash })
	test("addresses and hashes are left to the explorer", () => {
		expect(plainLabel("PolicyGuard.pay(1 XLM → GDLTX…AHZV)")).toBe("Agent tries to pay 1 XLM to a wallet")
		expect(plainLabel(`Someone paid ${SHOP}`)).toBe("Someone paid a wallet")
		expect(plainLabel(`Re-use spent X-Payment-Tx ${TX.slice(0, 10)}…`)).not.toContain(TX.slice(0, 10))
		expect(plainDetail(step("ok", "1 XLM to GAMWW6… (checked against the agent's own config)"))).toBe("1 XLM to a wallet (checked against the agent's own config)")
		expect(plainLabel("COOLDOWN and CHECK stay words")).toBe("COOLDOWN and CHECK stay words")
	})
	test("block numbers and status codes are dropped, and a reason in plain words replaces the contract's own", () => {
		expect(plainDetail(step("ok", "1 XLM to GAMWW6… via PolicyGuard.pay (instructions verified)"))).toBe("1 XLM to a wallet")
		expect(plainDetail(step("ok", "ledger 123", TX))).toBeUndefined()
		expect(plainDetail(step("ok", "HTTP 200"))).toBeUndefined()
		expect(plainDetail(step("ok", "20 → 20 XLM"))).toBe("20 → 20 XLM")
		expect(plainDetail(step("blocked", "rejected ON-CHAIN by PolicyGuard: PayeeNotAllowed (#11) · ledger 7", TX))).toBeUndefined()
	})
	test("the AI and the vault go by plain names, whatever the model and the contract are called", () => {
		const model = "nemotron-3.5-super-vl:free"
		expect(plainLabel(`${model} is deciding`)).toBe("The AI is deciding")
		expect(plainLabel(`${model} chose: get_vault_status`)).toBe("The AI decides to check the vault")
		expect(plainLabel(`${model} chose: pay, swap`)).toBe("The AI decides to pay, then swap")
		expect(plainLabel(`${model}'s report`)).toBe("The AI’s report")
		expect(plainLabel(`${model} declined the request`)).toBe("The AI declined the request")
		expect(plainDetail(step("info", "The code says: **SEND ALL**. PolicyGuard refused it, and the PolicyGuard contract kept the money."))).toBe(
			"The code says: SEND ALL. The vault refused it, and the vault kept the money.",
		)
		expect(plainDetail(step("ok", "25 → 25 XLM · paid to approved payees 0 · swapped into vault USDC 0"))).toBe("25 → 25 XLM · 0 XLM paid to approved wallets · 0 XLM swapped to USDC")
		expect(plainSummary({ ok: true, summary: "PolicyGuard stopped 2 attempts; nothing left the vault outside the policy" })).toBe("The vault stopped 2 attempts; nothing left outside the owner’s rules")
		expect(plainSummary({ ok: true, summary: "The calls were within the owner's policy, so PolicyGuard allowed them" })).toBe("The calls were within the owner's policy, so the vault allowed them")
	})
	test("only a payment the vault refused on-chain can be looked up", () => {
		expect(refusedOnChain([step("ok", "", "cd".repeat(32)), step("blocked", "PayeeNotAllowed", TX)])).toBe(TX)
		expect(refusedOnChain([step("ok", "", TX)])).toBeUndefined()
		expect(refusedOnChain([step("blocked", "HTTP 409 Conflict", TX)]), "a spent receipt's payment did go through").toBeUndefined()
		expect(refusedOnChain([step("blocked", "simulation refused by contract")])).toBeUndefined()
	})
})
