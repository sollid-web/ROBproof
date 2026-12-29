/**
 * Decides who answers a visitor: the first AI that can, then a script. When an AI runs out, the same
 * attack carries on with the next one. Visitors are never told why: the reasons go to the server's log.
 */
import type { Emit, Outcome } from "./core.js";
import { AiDown, type Provider } from "./models.js";

/** AIs that ran out, by when to ask them again, so the next visitors don't wait for them. */
const restsUntil = new Map<string, number>();
export const forgetRests = () => restsUntil.clear();

export type AiRun = {
  ais: Provider[];
  emit: Emit;
  /** Clears the steps of an AI that stopped before it did anything. */
  restart: () => void;
  /** Must throw AiDown only if nothing was sent to the ledger: the next AI starts over. */
  start: (ai: Provider) => Promise<Outcome>;
  script: (emit: Emit) => Promise<Outcome>;
  /** Tells the visitor that a script is at work, and in `note` what it does if that isn't what they asked. */
  label: string;
  note?: string;
  /** One of our own example attacks, so an AI that doesn't try it has not done its job. */
  readyMade: boolean;
  /** Counts one run on the main AI, or says why there are none left. */
  take: () => string | undefined;
};

export async function runWithAi({ ais, emit, restart, start, script, label, note, readyMade, take }: AiRun): Promise<Outcome> {
  const why: string[] = [];
  for (const ai of ais) {
    const key = `${ai.baseUrl} ${ai.model}`;
    const restMs = (restsUntil.get(key) ?? 0) - Date.now();
    if (restMs > 0) {
      why.push(`${ai.model}: rests ${Math.ceil(restMs / 1000)} s more`);
      continue;
    }
    const none = ai.tester ? undefined : take();
    if (none) {
      why.push(`${ai.model}: ${none}`);
      continue;
    }
    try {
      const outcome = await start(ai);
      if (!(outcome.untested && readyMade && ai.tester)) return outcome;
      why.push(`${ai.model}: didn't try the attack`);
    } catch (e) {
      if (!(e instanceof AiDown)) throw e;
      restsUntil.set(key, Date.now() + e.restMs);
      why.push(`${ai.model}: ${e.message} Not asked again for ${Math.round(e.restMs / 1000)} s`);
    }
    restart();
    console.log(`[ai] moved on. ${why.at(-1)}`);
  }
  console.log(`[ai] scripted. ${why.join(" · ") || "no AI is set up"}`);
  emit({ id: "script", label, status: "info", detail: note });
  return script((s) => emit({ ...s, id: `script-${s.id}`, by: "script" }));
}
