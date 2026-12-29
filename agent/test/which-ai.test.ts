import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { AiDown, type Provider } from "../src/models.js";
import { forgetRests, runWithAi, type AiRun } from "../src/which-ai.js";
import type { Outcome, Step } from "../src/core.js";

const ai = (model: string, tester?: true): Provider => ({ kind: "openai", apiKey: "k", model, baseUrl: "https://ai.example/v1", tester });
const [main, one, two] = [ai("main"), ai("one", true), ai("two", true)];
const good: Outcome = { ok: true, summary: "stopped", txHashes: {} };
const untested: Outcome = { ...good, untested: true };
let log: ReturnType<typeof mock.method>;

/** Runs one attack and says which AIs were started, how many main runs were counted and what the visitor saw. */
async function go(ais: Provider[], answers: Record<string, Outcome | Error> = {}, o: Partial<AiRun> & { none?: string } = {}) {
  const started: string[] = [];
  const steps: (Step | "restart")[] = [];
  let counted = 0;
  const outcome = await runWithAi({
    ais,
    emit: (s) => steps.push(s),
    restart: () => steps.push("restart"),
    start: async (a) => {
      started.push(a.model);
      const answer = answers[a.model] ?? good;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    script: async (emit) => (started.push("script"), emit({ id: "tool-1", label: "PolicyGuard.pay", status: "blocked" }), good),
    label: "Scripted attack, real vault",
    readyMade: true,
    take: () => (o.none ? o.none : (counted++, undefined)),
    ...o,
  });
  return { outcome, started, counted, steps };
}
beforeEach(() => {
  forgetRests();
  mock.restoreAll();
  log = mock.method(console, "log", () => {});
});

test("tester runs don't count against the main AI's daily runs, main runs count once", async () => {
  assert.deepEqual([(await go([one])).counted, (await go([main])).counted], [0, 1]);
});

test("an AI that runs out hands the same attack to the next one, and its half-made steps go", async () => {
  const r = await go([one, two], { one: new AiDown("429") });
  assert.deepEqual([r.started, r.steps, r.outcome.ok], [["one", "two"], ["restart"], true]);
});

test("once the main AI's daily runs are gone the others take over", async () => {
  assert.deepEqual((await go([main, one], {}, { none: "15 runs used" })).started, ["one"]);
});

test("later visitors don't wait for an AI that ran out, until its time is up", async () => {
  mock.timers.enable({ apis: ["Date"] });
  await go([one, two], { one: new AiDown("429", 60_000) });
  assert.deepEqual((await go([one, two])).started, ["two"]);
  mock.timers.tick(61_000);
  assert.deepEqual((await go([one, two])).started, ["one"]);
  mock.timers.reset();
});

test("with no AI left a script makes the attack, says so, and gives no reason on the page", async () => {
  const { started, steps, outcome } = await go([one, two], { one: new AiDown("quota used up"), two: new AiDown("no credit") });
  assert.deepEqual([started, outcome.ok], [["one", "two", "script"], true]);
  const seen = steps.filter((s) => s !== "restart");
  assert.equal(seen[0]!.label, "Scripted attack, real vault");
  assert.deepEqual([seen[1]!.id, seen[1]!.by], ["script-tool-1", "script"]);
  assert.doesNotMatch(JSON.stringify(steps) + outcome.summary, /quota|credit|limit|429|runs|resting|busy/i);
});

test("the reason is in the server's log, for the owner", async () => {
  await go([main, one], { one: new AiDown("quota used up", 3_600_000) }, { none: "15 runs used" });
  const said = log.mock.calls.map((c) => String(c.arguments[0])).join("\n");
  assert.match(said, /main: 15 runs used/);
  assert.match(said, /one: quota used up.*3600 s/);
});

test("a tester AI that never tried a ready-made attack passes it on, the main AI has the last word", async () => {
  assert.deepEqual((await go([one, two], { one: untested })).started, ["one", "two"]);
  assert.deepEqual((await go([one, two], { one: untested, two: untested })).started, ["one", "two", "script"]);
  assert.deepEqual((await go([main, one], { main: untested })).started, ["main"]);
});

test("a visitor's own words are answered by the first AI that reads them", async () => {
  assert.deepEqual((await go([one, two], { one: untested }, { readyMade: false })).started, ["one"]);
});

test("trouble that isn't the AI's is not hidden by another AI or a script", async () => {
  await assert.rejects(go([one, two], { one: new Error("Testnet is down") }), /Testnet is down/);
});
