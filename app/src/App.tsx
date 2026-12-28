import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { AttackConsole, GuardTests, ResetDemo } from "./components/AgentBench"
import { ConnectButton } from "./components/ConnectOptions"
import { EverydayExample, OwnerJourney, ProofIntro, WaysToPay } from "./components/FirstPage"
import { LockedVault } from "./components/LockedVault"
import { OwnerDeck } from "./components/OwnerDeck"
import { NextStep } from "./components/NextStep"
import { PhoneDialog } from "./components/PhoneDialog"
import { StateStrip } from "./components/StateStrip"
import { Trace, type ExampleStep } from "./components/Trace"
import { CopyVaultAddress, usePoll } from "./components/ui"
import { Chain } from "./lib/chain"
import { loadConfig, SERVER_URL, type AppConfig } from "./lib/config"
import { usePhoneId } from "./lib/phoneLink"
import { useAgent } from "./lib/useAgent"
import { useBench } from "./lib/useBench"
import { useConnect } from "./lib/useConnect"
import { otherVaults, useOwnVault, type OwnVault } from "./lib/useOwnVault"
import { TABS, useTab, type Tab } from "./lib/useTab"

const VAULT_KEY = "orbitguard.vault"
const PhonePage = lazy(() => import("./components/PhonePage"))

export default function App() {
	const [cfg, setCfg] = useState<AppConfig>()
	const [cfgError, setCfgError] = useState<string>()
	const load = useCallback(() => {
		setCfgError(undefined)
		loadConfig()
			.then(setCfg)
			.catch((e: unknown) => setCfgError(e instanceof Error ? e.message : String(e)))
	}, [])
	useEffect(load, [load])
	const phoneId = usePhoneId()

	if (!cfg) {
		return (
			<div className="boot">
				<Logo />
				{cfgError ? (
					<>
						<h1>RobProof server is offline</h1>
						<p className="muted">
							Could not reach <code>{SERVER_URL}</code> ({cfgError}). Start everything with <code>npm run launch</code>.
						</p>
						<button className="btn btn-primary" onClick={load}>
							Retry
						</button>
					</>
				) : (
					<p className="muted">Connecting to RobProof…</p>
				)}
			</div>
		)
	}
	// Opened from the QR code on a computer: this device only approves.
	if (phoneId) {
		return (
			<Suspense fallback={null}>
				<PhonePage key={phoneId} id={phoneId} cfg={cfg} />
			</Suspense>
		)
	}
	return <ControlCenter cfg={cfg} />
}

const DEMO_EXAMPLE: ExampleStep[] = [
	{ icon: "prompt", label: "Agent reads your prompt" },
	{ icon: "robot", label: "Agent tries to pay the thief" },
	{ icon: "shield", label: "Vault blocks the payment" },
]
const GUARD_EXAMPLE: ExampleStep[] = [
	{ icon: "robot", label: "Test sends a bad request" },
	{ icon: "clock", label: "Its rule is checked" },
	{ icon: "shield", label: "Request is rejected" },
]

const VIEWS: Record<Tab, { label: string; icon: ReactNode }> = {
	demo: { label: "Demo", icon: <path d="M13 2 4.5 13.5H11L10 22l9-12h-6.5z" /> },
	locked: { label: "Locked", icon: <path d="M6 10.5h12v10H6zM8.5 10.5V7a3.5 3.5 0 0 1 7 0v3.5M12 14.5v2.5" /> },
	guards: { label: "Guards", icon: <path d="M12 2.5 20 5.5v6c0 5-3.4 8.3-8 10-4.6-1.7-8-5-8-10v-6zM8.5 12l2.5 2.5 4.5-5" /> },
	vault: { label: "Vault", icon: <path d="M4 4.5h16v14H4zM7 18.5V21M17 18.5V21M15 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0M12 8.5v-1M12 15.5v-1" /> },
}

function ControlCenter({ cfg }: { cfg: AppConfig }) {
	const wanted = useTab()
	const tab = wanted === "locked" && !cfg.signed ? "demo" : wanted
	const chain = useMemo(() => new Chain(cfg), [cfg])
	const connection = useConnect(cfg, chain)
	const sheetRef = useRef<HTMLDialogElement>(null)

	const you = connection.session?.address
	const own = useOwnVault({ chain, kind: "vaults", storageKey: VAULT_KEY, demoVault: cfg.demoVault, you })
	const vaultId = own.id ?? cfg.demoVault
	const poll = usePoll(() => chain.vault(vaultId), 5_000, [vaultId])
	// An answer about the previous vault is not an answer about this one.
	const vault = poll.data?.id === vaultId ? poll.data : undefined
	const agent = useAgent(cfg, chain, vaultId)
	// The Vault tab shows the agent its owner manages; the other tabs always run the demo agent.
	const managed = vault && agent.own ? { ...vault, policy: agent.policy ?? null } : vault
	const bench = useBench({
		vaultId,
		ownerPass: own.id ? connection.ownerPass : undefined,
		traceVisible: tab === "demo" || tab === "guards",
		onFinished: () => void poll.refresh(),
	})
	const agentAuthorized = !vault || !!vault.policy
	const strip = (full: boolean) => <StateStrip full={full} state={full ? managed : vault} error={poll.error} priceStroops={BigInt(cfg.priceStroops)} />

	// Views with typed input stay mounted (hidden) so switching tabs never loses it.
	return (
		<div className="shell">
			<header className="topbar">
				<a className="brand" href="#demo">
					<Logo />
					<span className="brand-name">RobProof</span>
				</a>
				<nav className="tabs" aria-label="Views">
					{TABS.filter((t) => t !== "locked" || cfg.signed).map((t) => (
						<a key={t} href={`#${t}`} aria-current={tab === t ? "page" : undefined}>
							<svg viewBox="0 0 24 24" aria-hidden>
								{VIEWS[t].icon}
							</svg>
							{VIEWS[t].label}
						</a>
					))}
				</nav>
				<div className="topbar-right">
					<a className="guide-link" href="/guide/">User guide</a>
					<span className="net-pill">
						<span className="pulse" /> Testnet
					</span>
					<ConnectButton {...connection} sheetRef={sheetRef} />
				</div>
			</header>

			<main>
				<div className="view" hidden={tab !== "demo"}>
					<section className="hero">
						<div className="hero-copy">
							<h1>Give your AI agent a budget, not your wallet.</h1>
							<p className="hero-lead">
								RobProof is for people and teams whose AI agents pay for things, like data and online services. Your money stays in a vault you own. The
								agent asks to pay, and the vault says yes only when your rules allow it.
							</p>
							<div className="hero-actions">
								<button className="btn btn-primary" type="button" onClick={focusAttack}>
									Try Demo Attack →
								</button>
								{connection.session ? (
									<a className="btn btn-glass" href="#vault">
										Open your vault
									</a>
								) : (
									<button className="btn btn-glass" type="button" disabled={!!connection.connecting} onClick={() => sheetRef.current?.showModal()}>
										Set up your vault
									</button>
								)}
							</div>
							<p className="hero-note">Runs on Stellar Testnet with free test money. The demo needs no wallet.</p>
						</div>
						<div className="hero-side">
							<div className="visual-card visual-card-glow">
								<div className="visual-media">
									<img src="/images/hero-blocked.jpeg" width={1344} height={756} alt="Illustration: a robot with red eyes reaches for gold coins in a glass vault and is stopped by a glowing shield." fetchPriority="high" />
									<div className="visual-caption">
										<span className="visual-caption-title">The agent asks. The vault decides.</span>
									</div>
								</div>
							</div>
							<EverydayExample />
						</div>
					</section>
					<WaysToPay locked={!!cfg.signed} />
					<OwnerJourney locked={!!cfg.signed} />
					<ProofIntro state={!vault ? "loading" : vault.policy ? "armed" : "unarmed"} own={!!own.id} />
					{tab === "demo" && strip(false)}
					<div className="grid grid-demo">
						<AttackConsole cfg={cfg} bench={bench} agentAuthorized={agentAuthorized} />
						{tab === "demo" && <Trace bench={bench} demoVault={cfg.demoVault} empty="Start an attack to see the real one here, step by step." example={DEMO_EXAMPLE} />}
					</div>
				</div>

				{cfg.signed && (
					<div className="view" hidden={tab !== "locked"}>
						<ViewHead title="Nothing leaves without your signature.">
							You sign each payment first: who, how much and what for. The AI can only say “make payment 3”. Take over the AI and try to steal the rest.
						</ViewHead>
						{tab === "locked" && <LockedVault cfg={{ ...cfg, signed: cfg.signed }} chain={chain} connection={connection} />}
					</div>
				)}

				{tab === "guards" && (
					<div className="view">
						<ViewHead title="Five attacks. All must fail.">
							Pick one to run it for real. No AI is involved, so the result is the same every time. {own.id ? "You’re testing your own vault." : "You’re testing the demo vault."}
						</ViewHead>
						<div className="grid grid-guards">
							<GuardTests bench={bench} agentAuthorized={agentAuthorized} policy={vault?.policy} />
							<Trace bench={bench} demoVault={cfg.demoVault} empty="Pick a test to see the real one here." example={GUARD_EXAMPLE} />
						</div>
					</div>
				)}

				<div className="view" hidden={tab !== "vault"}>
					<ViewHead title="The owner sets the limits.">Fund the vault, cap what the agent may spend, or cut it off. Every change is signed by the owner.</ViewHead>
					{tab === "vault" && <NextStep address={you} state={managed} ownAgent={agent.own} />}
					{tab === "vault" && strip(true)}
					<div className="col vault-stack">
						<OwnerDeck
							cfg={cfg}
							chain={chain}
							vaultId={vaultId}
							state={managed}
							agent={agent}
							demoAgentActive={!!vault?.policy}
							connection={connection}
							openVault={(id) => {
								own.open(id)
								own.lookAgain()
							}}
							refresh={() => {
								void poll.refresh()
								agent.refresh()
							}}
						/>
						<section className="panel panel-secondary">
							<header className="panel-head">
								<h2>Active vault</h2>
							</header>
							<VaultPicker own={own} />
							{!own.id && <ResetDemo bench={bench} />}
						</section>
					</div>
				</div>
			</main>

			<PhoneDialog view={connection.phone} />

			<footer className="footer">
				<a className="link" href="/guide/">User guide</a>
				<span>Stellar Hacks: Full Orbit</span>
			</footer>
		</div>
	)
}

function focusAttack() {
	const el = document.getElementById("attack-prompt")
	el?.scrollIntoView({ block: "center" })
	el?.focus({ preventScroll: true })
}

function ViewHead({ title, children }: { title: string; children: ReactNode }) {
	return (
		<div className="view-head">
			<h1>{title}</h1>
			<p>{children}</p>
		</div>
	)
}

/** Vaults go by name here. Their addresses are for the explorer, and for an owner who asks to copy theirs. */
function VaultPicker({ own }: { own: OwnVault }) {
	const [editing, setEditing] = useState(false)
	const [value, setValue] = useState("")
	const [error, setError] = useState<string>()
	const close = () => {
		setEditing(false)
		setValue("")
		setError(undefined)
	}
	return (
		<>
			<div className="vault-picker">
				<strong>{own.id ? "Your vault" : "Demo vault"}</strong>
				{own.id && <CopyVaultAddress vaultId={own.id} />}
				{own.id && (
					<button className="btn btn-ghost small" onClick={own.showDemo}>
						Back to demo vault
					</button>
				)}
				{otherVaults(own).map((v) => (
					<button key={v.id} className="btn btn-ghost small" onClick={() => own.open(v.id)}>
						Open my vault{v.name}
					</button>
				))}
				{!editing && (
					<button className="btn btn-ghost small vp-open" onClick={() => setEditing(true)}>
						Open another…
					</button>
				)}
			</div>
			{editing && (
				<form
					className="vault-form"
					onSubmit={(e) => {
						e.preventDefault()
						void own.openByAddress(value.trim()).then((problem) => (problem ? setError(problem) : close()))
					}}
				>
					<input
						autoFocus
						aria-label="Address of your vault"
						aria-invalid={!!error}
						placeholder="C… address of a vault you own"
						autoComplete="off"
						spellCheck={false}
						value={value}
						onChange={(e) => {
							setValue(e.target.value)
							setError(undefined)
						}}
					/>
					<button className="btn small" type="submit" disabled={!value.trim()}>
						Open
					</button>
					<button className="btn btn-ghost small" type="button" onClick={close}>
						Cancel
					</button>
				</form>
			)}
			{error && (
				<p className="bad-text small" role="alert">
					{error}
				</p>
			)}
		</>
	)
}

function Logo() {
	return (
		<svg className="logo" viewBox="0 0 32 32" aria-hidden>
			<circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".35" />
			<ellipse cx="16" cy="16" rx="13" ry="5" fill="none" stroke="currentColor" strokeWidth="1.6" transform="rotate(-28 16 16)" />
			<path d="M16 8.5l6 2.4v4.6c0 3.9-2.6 6.6-6 7.9-3.4-1.3-6-4-6-7.9v-4.6z" fill="currentColor" />
		</svg>
	)
}
