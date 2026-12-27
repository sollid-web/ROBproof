/** Browser-side, read-only Stellar RPC access (no keys, no server in the path). */
import { Account, Address, BASE_FEE, Contract, rpc, scValToNative, TransactionBuilder, type xdr } from "@stellar/stellar-sdk"
import type { AppConfig } from "./config"

export type Policy = {
	max_spend: bigint
	cooldown_ms: bigint
	spent: bigint
	last_payment_ms: bigint
	last_swap_ms: bigint
	payees: string[]
}

export type VaultState = {
	id: string
	owner: string
	policy: Policy | null
	xlm: bigint
	usdc: bigint
	ledger: number
	fetchedAt: number
}

export class Chain {
	readonly server: rpc.Server
	constructor(readonly cfg: AppConfig) {
		this.server = new rpc.Server(cfg.rpcUrl)
	}

	async read(contractId: string, fn: string, args: xdr.ScVal[] = []): Promise<unknown> {
		const tx = new TransactionBuilder(new Account(this.cfg.agent, "0"), {
			fee: BASE_FEE,
			networkPassphrase: this.cfg.networkPassphrase,
		})
			.addOperation(new Contract(contractId).call(fn, ...args))
			.setTimeout(30)
			.build()
		const sim = await this.server.simulateTransaction(tx)
		if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error)
		return sim.result ? scValToNative(sim.result.retval) : undefined
	}

	async vault(vaultId: string): Promise<VaultState> {
		const vaultAddr = new Address(vaultId).toScVal()
		const [owner, policy, xlm, usdc, latest] = await Promise.all([
			this.read(vaultId, "owner"),
			this.read(vaultId, "get_policy", [new Address(this.cfg.agent).toScVal()]),
			this.read(this.cfg.token, "balance", [vaultAddr]),
			this.read(this.cfg.quoteToken, "balance", [vaultAddr]).catch(() => 0n),
			this.server.getLatestLedger(),
		])
		return {
			id: vaultId,
			owner: owner as string,
			policy: (policy as Policy | undefined) ?? null,
			xlm: xlm as bigint,
			usdc: usdc as bigint,
			ledger: latest.sequence,
			fetchedAt: Date.now(),
		}
	}

	async accountXlm(address: string): Promise<bigint | null> {
		try {
			return (await this.read(this.cfg.token, "balance", [new Address(address).toScVal()])) as bigint
		} catch {
			return null
		}
	}
}
