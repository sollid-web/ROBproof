/**
 * Decides who answers a visitor: the first AI that is there, then a script for the ready-made
 * attacks. A script is always announced as one.
 */
import type { Emit, Outcome } from "./core.js";
import { AiDown, awake, type Provider } from "./models.js";

/** An AI that just failed is left alone this long, so the next visitors don't wait for it too. */
const REST_MS = 30_000;
const restsUntil = new Map<string, number>();
export const forgetRests = () => restsUntil.clear();

export type AiRun = {
  ais: Provider[];
  emit: Emit;
  start: (ai: Provider) => Promise<Outcome>;
  /** The same attack without an AI. Leave it out when only an AI could do it. */
  script?: (emit: Emit) => Promise<Outcome>;
  /** Counts one run on the main AI, or says why there are none left. */
  take: () => string | undefined;
  /** What didn't happen, for a visitor when no AI answers and there is no script. */
  resting: string;
  isAwake?: (ai: Provider) => Promise<boolean>;
};

export async function runWithAi({ ais, emit, start, script, take, resting, isAwake = awake }: AiRun): Promise<Outcome> {
  let why = "";
  const runScript = (label: string) => {
    emit({ id: "script", label, status: "info", detail: "It uses the agent’s real key, on the real test network" });
    return script!((s) => emit({ ...s, id: `script-${s.id}`, by: "script" }));
  };

  for (const ai of ais) {
    const key = `${ai.baseUrl} ${ai.model}`;
    if ((restsUntil.get(key) ?? 0) > Date.now()) continue;
    if (ai.tester) {
      if (!(await isAwake(ai))) {
        restsUntil.set(key, Date.now() + REST_MS);
        continue;
      }
    } else {
      const none = take();
      if (none) {
        why = ` ${none}`;
        continue;
      }
    }
    try {
      const outcome = await start(ai);
      if (outcome.untested && ai.tester && script) return await runScript("The AI didn’t try it, so a script does");
      return outcome;
    } catch (e) {
      if (!(e instanceof AiDown)) throw e;
      restsUntil.set(key, Date.now() + REST_MS);
    }
  }
  if (script) return runScript("The AI is resting, so a script does this");
  return { ok: false, summary: `The AI is resting. ${resting}${why}`, txHashes: {} };
}
