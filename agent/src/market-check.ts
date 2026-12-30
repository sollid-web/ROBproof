/** Read-only look at the Testnet market: what the pool pays both ways, next to the Reflector price. */
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { AGENT } from "./core.js";
import { QUOTE_TOKEN, read, REFLECTOR, ROUTER, TOKEN } from "./stellar.js";

const i = (v: bigint) => nativeToScVal(v, { type: "i128" });
const path = (a: string, b: string) => xdr.ScVal.scvVec([new Address(a).toScVal(), new Address(b).toScVal()]);
const XLM = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XLM")]);
const say = (o: unknown) => console.log("::notice::" + JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
const dec = Number(await read(REFLECTOR, "decimals", [], AGENT));
const res = Number(await read(REFLECTOR, "resolution", [], AGENT));
const last = (await read(REFLECTOR, "lastprice", [XLM], AGENT)) as { price: bigint; timestamp: bigint };
const oracle = Number(last.price) / 10 ** dec;
say({ oracle, ageS: Date.now() / 1000 - Number(last.timestamp), resolution: res, decimals: dec });
const hist = (await read(REFLECTOR, "prices", [XLM, nativeToScVal(24, { type: "u32" })], AGENT).catch((e) => String(e))) as { price: bigint }[];
say({ history: Array.isArray(hist) ? hist.map((h) => +(Number(h.price) / 10 ** dec).toFixed(5)) : hist });
const pair = String(await read(ROUTER, "router_pair_for", [new Address(TOKEN).toScVal(), new Address(QUOTE_TOKEN).toScVal()], AGENT));
say({ pair, token0: await read(pair, "token_0", [], AGENT), reserves: await read(pair, "get_reserves", [], AGENT) });
for (const n of [1, 5, 20, 100]) {
  const sell = (await read(ROUTER, "router_get_amounts_out", [i(BigInt(n * 1e7)), path(TOKEN, QUOTE_TOKEN)], AGENT)) as bigint[];
  const buy = (await read(ROUTER, "router_get_amounts_out", [i(BigInt(Math.round(n * oracle * 1e7))), path(QUOTE_TOKEN, TOKEN)], AGENT)) as bigint[];
  const sp = Number(sell.at(-1)) / 1e7 / n, bp = (n * oracle) / (Number(buy.at(-1)) / 1e7);
  say({ xlm: n, sellPrice: sp, sellVsOraclePct: (sp / oracle - 1) * 100, buyPrice: bp, buyVsOraclePct: (bp / oracle - 1) * 100 });
}
