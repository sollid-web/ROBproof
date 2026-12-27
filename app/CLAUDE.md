# CLAUDE.md — RobProof Control Center (`/app`)

## Commands

```bash
npm run launch                 # from repo root: server (:4021) + this app (:5173)
npm run dev   --workspace app  # app only (needs the server running for config/bench)
npm run build --workspace app  # tsc -b && vite build — must stay error-free
npm run lint  --workspace app
```

## Architecture

Vite + React 19 + TypeScript, no router, no scaffold-generated clients. The
app reads everything it needs from the server (`GET /api/config`) and Testnet
RPC. In dev the server is `http://localhost:4021`; a production build uses its
own origin, because the server also serves the app. `PUBLIC_SERVER_URL` overrides both.

- `src/lib/config.ts` — `loadConfig`, explorer/Lab link helpers, formatting.
- `src/lib/chain.ts` — read-only RPC simulation: vault state (`get_policy`,
  balances, owner, ledger), Reflector prices + Soroswap pool price.
- `src/lib/failure.ts` — `explainFailure`: owner errors in plain English; cancelling a prompt is not an error.
  Raw errors go to the console only.
- `src/lib/owner.ts` — owner sessions (lazy-loaded): Stellar Wallets Kit wallet
  (signs itself) or `smart-account-kit` passkey (fees via server relayer
  `/api/relay`). `OwnerSession.invoke` signs `set_policy` / `revoke` / `withdraw` (PolicyGuard v3 spec), `fund`
  deposits XLM, plus `friendbot` and `deployVault` (`POST /api/vaults`).
  On a browser that has never seen the passkey, the kit asks `/api/accounts` where the account is and verifies the
  answer itself; `findVaults` (`GET /api/vaults?owner=`) then opens the owner's newest vault.
- `src/lib/bench.ts` — `POST /api/control/:action` NDJSON stream reader and
  `GET /api/audit`.
- `src/lib/proof.ts` — the recorded runs (`testnet-proof.json`, `testnet-proof-locked.json`) and the card for each check.
- `src/lib/useTab.ts` — the views (`#demo`, `#locked` when the server has a signed vault, `#guards`, `#vault`, `#proof`); the URL
  hash is the only state. `useBench.ts` holds the one agent run every view shares,
  `useConnect.ts` the owner session. Demo and Vault stay mounted when hidden (typed input).
- `src/components/` — `FirstPage` (what RobProof is for, the two vaults and the owner's path, above the attack demo), `StateStrip` (5 s poll), `OraclePanel`, `OwnerDeck`, `NextStep` (what to do next on the Vault page), `ConnectOptions`
  (header sheet), `AttackBox` (prompt attacks), `AgentBench` (attack console, scripted tests),
  `Trace`, `PolicyFlow` (how the contract checks a request), `GuardArt` (one picture per attack), `PolicyCard` (owner limits form, off until the rules have loaded), `PayeeList` (approved wallets), `AgentChooser` (RobProof's or own agent), `LockedVault` (the Locked tab), `CircuitBoard`, `AuditLog`, shared `ui.tsx` (polling hook, toasts, links,
  countdown, sparkline).
- `src/lib/plain.ts` — plain-English wording for server and contract messages. Display only: the raw text still
  shows underneath, and unknown messages pass through unchanged.
- `guide/index.html` + `src/guide.css` — the user guide, a static second page at `/guide/`. Its pictures are real
  screenshots in `public/images/guide/`, each with a `-phone.jpg` version for screens up to 560px. Change the guide when a label, control or message in the app changes.
- `src/styles.css` — the whole theme (dark, CSS variables, no CSS framework).
  Fonts: Plus Jakarta Sans (`--sans`, all UI text), JetBrains Mono (`--mono`, exact values:
  amounts, times, addresses, hashes, error codes; use `.num`, or `<Amounts>` inside a sentence).
  Colour meaning: amber = main buttons, blocked and failed (failed adds a cross and a dashed edge); green = allowed;
  violet = the attacker. No red.
  Only focal cards get the lit edge and glow (`.visual-card-glow`, `.bench`, `.circuit`, `.strip-full`, `.audit`); secondary rows are recessed (`--inset`).

Rules: verify Stellar SDK / kit signatures against `node_modules/**/*.d.ts`
(SDK 17 XDR uses plain properties); never put secrets in the app — anything
privileged goes through the server; keep a single `@stellar/stellar-sdk` copy
(`resolve.dedupe` in `vite.config.ts`, root `overrides`).
