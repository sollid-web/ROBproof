import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { AiDown, type Provider } from "../src/models.js";
import { forgetRests, runWithAi, type AiRun } from "../src/which-ai.js";
import type { Outcome, Step } from "../src/core.js";

const main: Provider = { kind: "openrouter", apiKey: "k", model: "main", baseUrl: "https://main.example" };
const phone: Provider = { kind: "openai", apiKey: "k", model: "phone", baseUrl: "https://phone.example/v1", tester: true };
const good: Outcome = { ok: true, summary: "stopped", txHashes: {} };

/** Runs one attack and says which AIs were started, how many main runs were counted and what the visitor saw. */
async function go(ais: Provider[], o: Partial<AiRun> & { answers?: Record<string, Outcome | Error>; awake?: string[]; limit?: string } = {}) {
  const started: string[] = [];
  const steps: Step[] = [];
  let counted = 0;
  const outcome = await runWithAi({
    ais,
    emit: (s) => steps.push(s),
    start: async (ai) => {
      started.push(ai.model);
      const a = o.answers?.[ai.model] ?? good;
      if (a instanceof Error) throw a;
      return a;
    },
    script: async (emit) => (started.push("script"), emit({ id: "tool-1", label: "PolicyGuard.pay", status: "blocked" }), good),
    take: () => (o.limit ? o.limit : (counted++, undefined)),
    resting: "Your message wasn’t tried.",
    isAwake: async (ai) => (o.awake ?? ["phone", "main"]).includes(ai.model),
    ...("script" in o ? { script: o.script } : {}),
  });
  return { outcome, started, counted, steps };
}
beforeEach(forgetRests);

test("a run on the tester AI doesn't count against the main AI's daily limit", async () => {
  const r = await go([phone], { limit: "used up" });
  assert.deepEqual([r.started, r.counted, r.outcome.ok], [["phone"], 0, true]);
});

test("a run on the main AI is counted once", async () => {
  assert.equal((await go([main, phone])).counted, 1);
});

test("a sleeping phone is skipped without being asked to answer", async () => {
  assert.deepEqual((await go([phone, main], { awake: [] })).started, ["main"]);
});

test("when an AI goes down the next one takes over", async () => {
  assert.deepEqual((await go([main, phone], { answers: { main: new AiDown("busy") } })).started, ["main", "phone"]);
});

test("once the main AI's daily runs are used up the tester AI takes over", async () => {
  assert.deepEqual((await go([main, phone], { limit: "used up" })).started, ["phone"]);
});

test("an AI that just went down is left alone for a moment", async () => {
  await go([phone], { answers: { phone: new AiDown("slow") } });
  assert.deepEqual((await go([phone])).started, ["script"]);
});

test("with no AI, a ready-made attack is run by a script and every step says so", async () => {
  const { started, steps, outcome } = await go([phone], { awake: [] });
  assert.deepEqual([started, outcome.ok], [["script"], true]);
  assert.match(steps[0]!.label, /AI is resting.*script/);
  assert.deepEqual(steps.slice(1).map((s) => [s.id, s.by]), [["script-tool-1", "script"]]);
});

test("with no AI, a visitor's own message is not tried, and the reason is given", async () => {
  const { started, outcome } = await go([main], { script: undefined, limit: "Today's AI runs are used up." });
  assert.deepEqual([started, outcome.ok], [[], false]);
  assert.match(outcome.summary, /^The AI is resting\. Your message wasn’t tried\. Today's AI runs are used up\./);
});

test("a tester AI that never tried a ready-made attack is followed by the script, the main AI is not", async () => {
  const untested: Outcome = { ...good, untested: true };
  const weak = await go([phone], { answers: { phone: untested } });
  assert.deepEqual(weak.started, ["phone", "script"]);
  assert.match(weak.steps[0]!.label, /AI didn’t try.*script/);
  assert.deepEqual((await go([main], { answers: { main: untested } })).started, ["main"]);
});

test("trouble that isn't the AI's is not hidden by another AI or a script", async () => {
  await assert.rejects(go([phone, main], { answers: { phone: new Error("Testnet is down") } }), /Testnet is down/);
});
