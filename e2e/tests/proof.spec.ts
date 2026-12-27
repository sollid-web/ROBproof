import { expect, test } from "@playwright/test"
import { readFileSync } from "node:fs"
import { ALLOWANCE_GROUPS, countChecks, LOCKED_GROUPS, type ProofGroup, type RecordedRun, type Tile } from "../../app/src/lib/proof"

/** The recorded runs in the repo, against the cards the Proof page draws for them. No page is opened. */
const read = <T>(file: string) => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")) as T
const proof = read<RecordedRun & { policyGuardContractId: string }>("testnet-proof.json")
const locked = read<RecordedRun & { signedVaultContractId: string }>("testnet-proof-locked.json")

const runs: [string, RecordedRun, ProofGroup[]][] = [
	["allowance vault", proof, ALLOWANCE_GROUPS],
	["locked vault", locked, LOCKED_GROUPS],
]
for (const [name, run, groups] of runs) {
	const tiles = groups.flatMap((g): Tile[] => g.tiles)
	test(`${name}: every recorded check has exactly one card, and every card has a check`, () => {
		for (const c of run.checks) expect(tiles.filter((t) => t.match.test(c.name)), c.name).toHaveLength(1)
		for (const t of tiles) expect(run.checks.filter((c) => t.match.test(c.name)), t.title).toHaveLength(1)
	})
	test(`${name}: every recorded transaction is linked once, and every link has a transaction`, () => {
		const keys = tiles.flatMap((t) => t.txs.map(([k]) => k))
		expect([...keys].sort()).toEqual(Object.keys(run.transactions).sort())
		for (const hash of Object.values(run.transactions)) expect(hash).toMatch(/^[0-9a-f]{64}$/)
		expect(new Set(Object.values(run.transactions)).size).toBe(keys.length)
	})
}

test("the heading counts both recorded runs, and works without the locked one", () => {
	expect(countChecks([proof, locked])).toEqual({ passed: 16, total: 16 })
	expect(countChecks([proof])).toEqual({ passed: 9, total: 9 })
	expect(countChecks([{ ...proof, checks: proof.checks.map((c, i) => ({ ...c, pass: i > 0 })) }, locked])).toEqual({ passed: 15, total: 16 })
})

test("the server image ships both recorded runs", () => {
	const dockerfile = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8")
	for (const file of ["testnet-proof.json", "testnet-proof-locked.json"]) expect(dockerfile).toMatch(new RegExp(`^COPY .*\\b${file.replace(".", "\\.")}`, "m"))
})
