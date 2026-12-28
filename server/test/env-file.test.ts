/** The first `npm run launch` fills in a fresh `.env`. It must never touch a line somebody else wrote. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fillEnv, parseEnv } from "../src/envFile.js";

const example = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");

test("filling in a value changes that line only", () => {
  const before = "# keep me\nA=1\nB=\n#B=note\n\nC=3\n";
  assert.equal(fillEnv(before, { B: "two" }), "# keep me\nA=1\nB=two\n#B=note\n\nC=3\n");
});

test("a value the file has no line for is added at the end", () => {
  assert.equal(fillEnv("A=1\n", { B: "2" }), "A=1\nB=2\n");
  assert.equal(fillEnv("A=1", { B: "2" }), "A=1\nB=2\n");
});

test("a fresh copy of .env.example takes keys and vaults, and keeps everything else", () => {
  const made = { DEPLOYER_SECRET: "S1", AGENT_SECRET: "S2", RELAYER_SECRET: "S3", POLICY_GUARD_CONTRACT_ID: "C1", SIGNED_VAULT_CONTRACT_ID: "C2" };
  assert.deepEqual(parseEnv(fillEnv(example, made)), { ...parseEnv(example), ...made });
});

test("a new copy starts with the Locked tab on and no keys in it", () => {
  const env = parseEnv(example);
  assert.match(env.SIGNED_VAULT_WASM_HASH!, /^[0-9a-f]{64}$/);
  assert.match(env.SIGNED_VAULT_CONTRACT_ID!, /^C[A-Z2-7]{55}$/);
  for (const name of ["DEPLOYER_SECRET", "AGENT_SECRET", "RELAYER_SECRET", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) assert.equal(env[name], "");
});
