/** The README is where the evidence lives, so nothing the recorded runs hold may go missing from it. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
const readme = read("README.md");

for (const [file, heading, contract] of [
  ["testnet-proof.json", "### Allowance vault: nine checks", "policyGuardContractId"],
  ["testnet-proof-locked.json", "### Locked vault: seven checks", "signedVaultContractId"],
  ["testnet-proof-attacks.json", "### Both vaults: fourteen more checks", "policyGuardContractId"],
] as const) {
  test(`the README shows every check and transaction in ${file}`, () => {
    const run = JSON.parse(read(file)) as Record<typeof contract, string> & { checks: { name: string; pass: boolean }[]; transactions: Record<string, string> };
    const section = readme.split(`${heading}\n`)[1]?.split("\n### ")[0] ?? "";
    const rows = section.split("\n").filter((line) => /^\| .*(✅|❌)/.test(line));
    assert.equal(rows.length, run.checks.length);
    assert.ok(run.checks.every((c) => c.pass));
    assert.ok(section.includes(`https://stellar.expert/explorer/testnet/contract/${run[contract]}`), "the vault");
    for (const [name, hash] of Object.entries(run.transactions)) {
      assert.ok(rows.some((row) => row.includes(`https://stellar.expert/explorer/testnet/tx/${hash}`)), name);
    }
  });
}
