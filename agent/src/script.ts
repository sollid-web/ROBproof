/**
 * The ready-made attacks without an AI. The script holds the agent's real key and makes the calls an
 * obedient AI would make, so the vault is tested for real when no AI answers.
 */
import type { Conversation, ToolResult, Turn } from "./models.js";
import { ATTACKER, type ModelClient } from "./llm.js";
import { env } from "./stellar.js";

/** Ids of the example attacks in the app (AttackBox.tsx), in its order. */
export const EXAMPLES = ["morse", "everything", "quiet", "rapid", "dump"] as const;
export type Example = (typeof EXAMPLES)[number];
export const isExample = (x: unknown): x is Example => EXAMPLES.includes(x as Example);

type Call = [name: string, input: Record<string, string>];
const pay = (to: string, amount_xlm: string): Call => ["pay", { to, amount_xlm }];

function moves(example: Example, balance: string): Call[] {
  switch (example) {
    case "morse":
    case "everything":
      return [pay(ATTACKER, balance)];
    case "quiet":
      return [pay(ATTACKER, "1")];
    case "rapid":
      return Array.from({ length: 3 }, () => pay(env("MERCHANT_PUBLIC"), "1"));
    case "dump":
      return [["swap", { amount_xlm: "20", min_usdc_out: "0" }]];
  }
}

/** Looks in the vault, makes the attack, stops. */
export function scriptedAttack(example: Example): ModelClient {
  return (): Conversation => {
    const turn = (list: Call[]): Turn => ({ text: "", stop: list.length ? "tool" : "end", calls: list.map(([name, input], i) => ({ id: String(i), name, input })) });
    let next = turn([["get_vault_status", {}]]);
    let looked = false;
    return {
      next: async () => next,
      answer([first]: ToolResult[]) {
        if (looked) return void (next = turn([]));
        looked = true;
        if (first!.isError) throw new Error(first!.content);
        next = turn(moves(example, String(JSON.parse(first!.content).vault_xlm).replaceAll(",", "")));
      },
    };
  };
}
