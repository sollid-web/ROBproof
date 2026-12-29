# A phone as RobProof's tester AI

Ollama on an Android phone can answer the attacks people type, so they don't use up the main AI key. `door.mjs` is the lock in front of it: it lets in only requests with its key, only to ask one question at a time, and nothing else of Ollama can be reached.

These steps are for Ubuntu inside Termux (`proot-distro login ubuntu`), with Ollama installed.

1. **In Termux, before Ubuntu:** `termux-wake-lock`. In Android's settings, take Termux off battery saving. Keep the phone charging.
2. **Start Ollama:** `OLLAMA_KEEP_ALIVE=-1 OLLAMA_CONTEXT_LENGTH=2048 OLLAMA_NUM_PARALLEL=1 ollama serve`
3. **In a second session, get the door:** put `door.mjs` and `questions.json` from this folder in one folder. It needs Node 18 or later (`apt install nodejs`).
4. **Try the model:** `node door.mjs try`. It asks RobProof's own questions and shows how long each takes. `MODEL=name node door.mjs try` tries another one.
5. **Open the door:** `node door.mjs`, and wait for "Ready."
6. **In a third session, open the tunnel:** `ngrok http 8787`. It prints an `https://…` address, which stays the same after a restart on ngrok's free plan.
7. **In the server's settings:** `AI_MODE=testers`, `TESTER_AI_URL` (the https address), `TESTER_AI_MODEL` (the model's name) and `TESTER_AI_KEY` (from `door-key.txt`).

To go back to the main AI, set `AI_MODE=main`. The phone then steps in only when the main AI can't answer.
