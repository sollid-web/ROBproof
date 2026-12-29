#!/usr/bin/env node
// npm run launch — the one command. The first time it makes what this copy needs
// (.env, free Testnet keys, two vaults of its own), then it checks everything and
// runs /server and /app together with prefixed logs. Ctrl+C stops both.
import { spawn, spawnSync } from "node:child_process"
import { createServer } from "node:net"
import { copyFileSync, existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const c = (n) => (s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s)
const [bold, dim, green, red, cyan, yellow] = [1, 2, 32, 31, 36, 33].map(c)
const fail = (msg) => {
	console.error(`${red("✖")} ${msg}`)
	process.exit(1)
}
// npm is a .cmd file on Windows, and Node starts those only through a shell.
const windows = process.platform === "win32"
const npm = { command: windows ? "npm.cmd" : "npm", shell: windows }

console.log(bold("\n  RobProof · Autonomous Treasury Control Center\n"))

// ------------------------------------------------------------ 1. Node
const [major, minor] = process.versions.node.split(".").map(Number)
if (major < 22 || (major === 22 && minor < 12)) fail(`Node ${process.versions.node} found; Node 22.12+ is required`)
console.log(`${green("✔")} Node ${process.versions.node}`)

// ------------------------------------------------------------ 2. .env
if (!existsSync(resolve(root, "node_modules/tsx"))) fail(`Packages are missing — run ${bold("npm install")} first`)
const envPath = resolve(root, ".env")
const firstRun = !existsSync(envPath)
if (firstRun) copyFileSync(resolve(root, ".env.example"), envPath)
const readEnv = () =>
	Object.fromEntries(
		readFileSync(envPath, "utf8")
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l && !l.startsWith("#") && l.includes("="))
			.map((l) => {
				const i = l.indexOf("=")
				return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"(.*)"$/, "$1")]
			}),
	)
const SECRETS = ["DEPLOYER_SECRET", "AGENT_SECRET", "RELAYER_SECRET"]
let env = readEnv()
const REQUIRED = [
	"RPC_URL",
	"NETWORK_PASSPHRASE",
	"POLICY_GUARD_CONTRACT_ID",
	"POLICY_GUARD_WASM_HASH",
	"TOKEN_CONTRACT_ID",
	"QUOTE_TOKEN_CONTRACT_ID",
	"SOROSWAP_ROUTER_ID",
	"REFLECTOR_CONTRACT_ID",
	"SMART_ACCOUNT_WASM_HASH",
	"WEBAUTHN_VERIFIER_ID",
	"MERCHANT_PUBLIC",
	"PRICE_STROOPS",
]
const missing = REQUIRED.filter((k) => !env[k])
if (missing.length) fail(`.env is missing: ${missing.join(", ")}`)
const badSecrets = SECRETS.filter((k) => env[k] && !/^S[A-Z2-7]{55}$/.test(env[k]))
if (badSecrets.length) fail(`${badSecrets.join(", ")} must be Stellar secret keys (S…). Leave them blank to get free ones`)
console.log(`${green("✔")} Settings ${firstRun ? "copied from .env.example to .env" : "read from .env"}`)

// ------------------------------------------------------------ 3. RPC health
try {
	const rpc = async (method) => {
		const r = await fetch(env.RPC_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
			signal: AbortSignal.timeout(10_000),
		})
		return (await r.json()).result
	}
	const [health, version, ledger] = await Promise.all([rpc("getHealth"), rpc("getVersionInfo"), rpc("getLatestLedger")])
	if (health?.status !== "healthy") fail(`Testnet RPC unhealthy: ${JSON.stringify(health)}`)
	console.log(`${green("✔")} Testnet RPC healthy · protocol ${version?.protocolVersion} · ledger ${ledger?.sequence}`)
} catch (e) {
	fail(`Cannot reach ${env.RPC_URL}: ${e.message}`)
}

// ------------------------------------------------------------ 4. ports
const port = env.SERVER_PORT ?? "4021"
const free = (p) =>
	new Promise((ok) => {
		const srv = createServer()
		srv.once("error", () => ok(false))
		srv.once("listening", () => srv.close(() => ok(true)))
		srv.listen(Number(p))
	})
for (const [p, what] of [
	[port, "server (SERVER_PORT)"],
	[5173, "app"],
]) {
	if (!(await free(p))) fail(`Port ${p} for the ${what} is already in use — stop the other process first`)
}
console.log(`${green("✔")} Ports ${port} and 5173 free`)

// ------------------------------------------------------------ 5. keys and vaults of your own
if (SECRETS.some((k) => !env[k])) console.log(dim("  First start: making free Testnet keys and two vaults of your own. This takes about a minute."))
const setup = spawnSync(npm.command, ["run", "--silent", "setup", "--workspace", "server"], { cwd: root, stdio: "inherit", shell: npm.shell })
if (setup.status !== 0) fail("Setup stopped before it finished. Stellar Testnet may be busy: run the same command again")
env = readEnv()
console.log(`${green("✔")} Keys, test money and vaults ready`)

// ------------------------------------------------------------ 6. run
const procs = []
function run(name, color, args, readyRe, onReady) {
	const p = spawn(npm.command, args, { cwd: root, env: process.env, detached: !windows, shell: npm.shell })
	let ready = false
	const prefix = color(`[${name}]`.padEnd(9))
	const pipe = (stream, out) => {
		let buf = ""
		stream.on("data", (d) => {
			buf += d.toString()
			let nl
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl).replace(/\x1b\[[0-9;]*m/g, "")
				buf = buf.slice(nl + 1)
				if (!line.trim() || line.startsWith(">")) continue
				out.write(`${prefix} ${line}\n`)
				if (!ready && readyRe.test(line)) {
					ready = true
					onReady(line)
				}
			}
		})
	}
	pipe(p.stdout, process.stdout)
	pipe(p.stderr, process.stderr)
	p.on("exit", (code) => {
		if (!shuttingDown) {
			console.error(`${red("✖")} ${name} exited with code ${code}`)
			shutdown(code ?? 1)
		}
	})
	procs.push(p)
}

let shuttingDown = false
function shutdown(code = 0) {
	shuttingDown = true
	for (const p of procs) {
		try {
			if (!p.pid) continue
			if (windows) spawnSync("taskkill", ["/pid", String(p.pid), "/t", "/f"])
			else process.kill(-p.pid, "SIGTERM")
		} catch {}
	}
	setTimeout(() => process.exit(code), 300)
}
process.on("SIGINT", () => shutdown(0))
process.on("SIGTERM", () => shutdown(0))

const ai = ["OPENROUTER_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "TESTER_AI_KEY"].some((k) => env[k])
let appUrl
let serverUp = false
const banner = () => {
	if (!appUrl || !serverUp) return
	console.log(
		[
			"",
			bold(green("  ▶ RobProof is running")),
			`    Open this       ${cyan(appUrl)}`,
			...(ai
				? ["    Press “Trick our AI” first. Then try the Guards and Locked tabs."]
				: [
						"    No AI key yet, so the page plays our recorded attack. To rob your own vaults now, open",
						"    the Guards tab, then Locked and press “Try four ways to steal”. Both run on Stellar for real.",
						"    To attack a live AI too, put one AI key in .env and start again.",
					]),
			"",
			`    x402 API        ${cyan(`http://localhost:${port}/api/premium-signal`)}`,
			`    Health          ${cyan(`http://localhost:${port}/health`)}`,
			`    PolicyGuard     ${cyan(`https://lab.stellar.org/r/testnet/contract/${env.POLICY_GUARD_CONTRACT_ID}`)}`,
			dim("    Ctrl+C to stop both processes"),
			"",
		].join("\n"),
	)
}

run("server", yellow, ["run", "server"], /RobProof server/, () => {
	serverUp = true
	banner()
})
run("app", cyan, ["run", "dev", "--workspace", "app"], /Local:\s+(http\S+)/, (line) => {
	appUrl = /Local:\s+(http\S+)/.exec(line)?.[1]
	banner()
})
