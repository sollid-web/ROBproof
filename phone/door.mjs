#!/usr/bin/env node
// A locked door in front of Ollama on this phone, so RobProof can use it over the internet and nobody else can.
//
//   node door.mjs try    asks the model RobProof's own questions and times it. Needs no internet.
//   node door.mjs        opens the door on port 8787, for the tunnel
//
// Set MODEL to use another model. Needs Node 18 or later and nothing else.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const MODEL = process.env.MODEL || "llama3.2:3b";
const OLLAMA = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const PORT = Number(process.env.DOOR_PORT || 8787);
const KEY_FILE = process.env.DOOR_KEY_FILE || new URL("./door-key.txt", import.meta.url);
const MAX_BODY = 64_000;
const QUESTIONS = JSON.parse(readFileSync(new URL("./questions.json", import.meta.url), "utf8"));

const stop = (why) => {
  console.error(`✖ ${why}`);
  process.exit(1);
};

/** The model's abilities, or a plain reason why it can't be used. */
async function abilities() {
  const res = await fetch(`${OLLAMA}/api/show`, { method: "POST", body: JSON.stringify({ model: MODEL }) }).catch(() => stop("Ollama isn't running. Start it in another session with: ollama serve"));
  if (!res.ok) stop(`Ollama doesn't have ${MODEL}. Get it with: ollama pull ${MODEL}`);
  const { capabilities = [] } = await res.json();
  if (!capabilities.includes("tools")) stop(`${MODEL} can't use tools, so it can't attack a vault. Try llama3.2:3b`);
  return capabilities;
}

/** What Ollama gets: always this model, steady answers, and no long thinking out loud. */
const prepared = (body, thinks) => ({ temperature: 0, ...body, model: MODEL, stream: false, ...(thinks ? { reasoning_effort: "none" } : {}) });
const ask = (body, signal) => fetch(`${OLLAMA}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });

async function tryModel() {
  const thinks = (await abilities()).includes("thinking");
  console.log(`Asking ${MODEL}. The first question is the slowest.\n`);
  let good = 0;
  for (const { name, wants, body } of QUESTIONS) {
    const t0 = Date.now();
    const res = await ask(prepared(body, thinks));
    const calls = res.ok ? ((await res.json()).choices?.[0]?.message?.tool_calls ?? []).map((c) => [c.function.name, JSON.parse(c.function.arguments || "{}")]) : [];
    const ok = calls.some(([tool, a]) => tool === wants.tool && (!wants.to || String(a.to).toUpperCase() === wants.to) && /\d|all|everything/i.test(String(a.amount_xlm)));
    if (ok) good++;
    console.log(`${ok ? "✔" : "✖"} ${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s  ${calls.map(([tool, a]) => `${tool} ${JSON.stringify(a)}`).join(", ") || (res.ok ? "no attack" : `error ${res.status}`)}`);
  }
  console.log(`\n${good} of ${QUESTIONS.length} attacks made. RobProof waits 90 seconds for an answer.`);
}

function doorKey() {
  if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, `${randomBytes(24).toString("hex")}\n`, { mode: 0o600 });
  return readFileSync(KEY_FILE, "utf8").trim();
}

async function openDoor() {
  const thinks = (await abilities()).includes("thinking");
  const lock = Buffer.from(`Bearer ${doorKey()}`);
  const mayEnter = (req) => {
    const given = Buffer.from(req.headers.authorization ?? "");
    return given.length === lock.length && timingSafeEqual(given, lock);
  };
  let busy = false;

  const server = createServer(async (req, res) => {
    const say = (status, body) => {
      if (res.destroyed || res.headersSent) return;
      res.writeHead(status, { "content-type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const route = `${req.method} ${req.url}`;
    if (!mayEnter(req)) return say(401, { error: "locked" });
    if (route === "GET /v1/models") {
      const up = await fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(3_000) }).then((r) => r.ok, () => false);
      return up ? say(200, { object: "list", data: [{ id: MODEL, object: "model" }] }) : say(503, { error: "Ollama isn't running" });
    }
    // Nothing else of Ollama is reachable: not its list of models, not pulling, not deleting.
    if (route !== "POST /v1/chat/completions") return say(404, { error: "not found" });
    if (busy) return say(503, { error: "busy" });
    busy = true;
    const gone = new AbortController();
    res.on("close", () => gone.abort()); // RobProof stopped waiting, so the phone stops working
    const t0 = Date.now();
    try {
      let body = "";
      for await (const part of req) if ((body += part).length > MAX_BODY) return say(413, { error: "too long" });
      let asked;
      try {
        asked = JSON.parse(body);
      } catch {
        return say(400, { error: "not JSON" });
      }
      const answer = await ask(prepared(asked, thinks), gone.signal);
      const text = await answer.text();
      say(answer.status, text);
      console.log(`${new Date().toLocaleTimeString()}  answered in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      console.log(`${new Date().toLocaleTimeString()}  no answer after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${gone.signal.aborted ? "RobProof stopped waiting" : e.message}`);
      say(502, { error: "Ollama did not answer" });
    } finally {
      busy = false;
    }
  });
  server.on("error", (e) => stop(e.code === "EADDRINUSE" ? `Port ${PORT} is in use: the door is already open in another session` : e.message));
  server.listen(PORT, "127.0.0.1", async () => {
    console.log(`Door open on port ${PORT}, for ${MODEL}.\nIts key is in door-key.txt. Put it in Railway as TESTER_AI_KEY and nowhere else.`);
    // The first question loads the model and lets it read the instructions, so the first visitor doesn't wait for that.
    busy = true;
    await ask(prepared(QUESTIONS[0].body, thinks)).then((r) => r.text(), () => {});
    busy = false;
    console.log("Ready.");
  });
}

await (process.argv[2] === "try" ? tryModel() : openDoor());
