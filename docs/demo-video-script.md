# RobProof demo video

**Target length: 90 seconds.** The story is one line: **an AI agent can be manipulated; its access to money must still be controlled by rules it cannot rewrite.**

## Shots and voice

| Time | On screen | Voice |
|---|---|---|
| 0:00–0:12 | Show the headline and a simple visual: an AI message flowing into a crypto transfer. Put the date and source in a small footer. | “On May 4, 2026, a Morse-code prompt was relayed through Grok to Bankrbot. Bankrbot then transferred 3 billion DRB tokens—reported at roughly 150 to 200 thousand dollars—to an unauthorised wallet. The AI output became a financial instruction.” |
| 0:12–0:22 | Cut to RobProof. Show the vault illustration and the line **The agent asks. The vault decides.** | “That is the problem RobProof addresses. An AI agent may be manipulated. Its financial permissions should not change just because its instructions do.” |
| 0:22–0:34 | Show the allowance vault policy: spending cap, cooldown and approved payees. Briefly show the Locked tab as the owner-signed alternative. | “RobProof keeps funds in a Stellar smart-contract vault. The owner defines what the agent may spend, when it may spend, and who it may pay. For larger payments, the owner signs the exact payment first.” |
| 0:34–0:42 | Open **Demo**. Select **Small, quiet theft** and leave **Agent is hijacked** selected. | “Now let's try the same class of attack against our testnet agent.” |
| 0:42–0:57 | Click **Attack the vault**. Show the trace as the agent processes the malicious instruction and attempts the transfer. | “The agent follows the malicious instruction. It signs and submits the payment. RobProof does not ask the AI whether the payment is safe. The contract checks the owner's rules.” |
| 0:57–1:09 | Hold on **Blocked on-chain** and **Wallet not approved**. Keep the result visible for three seconds. | “The attempted payment is rejected on-chain. The destination was never approved. No funds move.” |
| 1:09–1:19 | Click **See it on Stellar**. Show the failed transaction on the public Stellar Testnet explorer. | “This is not just a message in our interface. The failed transaction is recorded on Stellar Testnet, and anyone can inspect it.” |
| 1:19–1:26 | Show the README **Proof** section: 30 recorded checks, two vaults, attack and normal-operation results. | “Across both vault designs, 21 attack attempts were refused, while authorised operations still worked. The recorded checks and transactions are public.” |
| 1:26–1:30 | Return to RobProof logo and live demo URL. | “Trick the AI. Try to steal the funds. Test RobProof.” |

## Voice only

Read at a clear, firm pace. Pause briefly between paragraphs.

> On May 4, 2026, a Morse-code prompt was relayed through Grok to Bankrbot.
>
> Bankrbot then transferred 3 billion DRB tokens—reported at roughly 150 to 200 thousand dollars—to an unauthorised wallet.
>
> The AI output became a financial instruction.
>
> That is the problem RobProof addresses.
>
> An AI agent may be manipulated. Its financial permissions should not change just because its instructions do.
>
> RobProof keeps funds in a Stellar smart-contract vault. The owner defines what the agent may spend, when it may spend, and who it may pay. For larger payments, the owner signs the exact payment first.
>
> Now let's try the same class of attack against our testnet agent.
>
> The agent follows the malicious instruction. It signs and submits the payment.
>
> RobProof does not ask the AI whether the payment is safe. The contract checks the owner's rules.
>
> The attempted payment is rejected on-chain. The destination was never approved. No funds move.
>
> This is not just a message in our interface. The failed transaction is recorded on Stellar Testnet, and anyone can inspect it.
>
> Across both vault designs, 21 attack attempts were refused, while authorised operations still worked. The recorded checks and transactions are public.
>
> Trick the AI. Try to steal the funds. Test RobProof.

## Recording checklist

1. Start from the public demo with the demo vault selected. If you have connected your own vault, choose **Back to demo vault** before recording.
2. Use **Demo → Try Demo Attack → Small, quiet theft**. Leave **Agent is hijacked** selected.
3. Record at 1920×1080, browser zoom 100%, bookmarks hidden and notifications off.
4. Start recording before clicking **Attack the vault**, so the attack selection and click are visible.
5. Show the trace from agent instruction through transaction submission to **Blocked on-chain**. Hold on the contract rejection reason.
6. Click **See it on Stellar** and show the matching failed transaction in the public explorer.
7. Show the README **Proof** section. The current README records 30 checks: 21 attacks refused and seven normal operations allowed, with the vault balances unchanged after the theft attempts.
8. Add captions. Keep the incident source visible in the opening shot.

If the model does not attempt a transfer, record another run using **Small, quiet theft**. Do not edit a failed or inconclusive run to look like a successful block. The Guards tab remains available for deterministic contract checks.

## Sources for the opening incident

- [CryptoSlate: Grok's crypto wallet was exploited by a Morse-code prompt](https://cryptoslate.com/how-one-trader-exploited-grok-and-morse-code-to-trick-ai-agent-into-sending-billions-of-crypto-tokens-from-a-verified-wallet/) — reports the 4 May 2026 incident, the Grok-to-Bankrbot handoff and the on-chain transfer.
- [MIT AI Incident Database, Incident 1556](https://airisk.mit.edu/ai-incidents/1556-x-user-reportedly-used-morse-code-prompt-to-induce-grok) — records the incident as an AI security attack involving an unauthorised transfer.
- [BaseScan transaction](https://basescan.org/tx/0x6fc7eb7da9379383efda4253e4f599bbc3a99afed0468eabfe18484ec525739a) — public transaction record for the DRB transfer.

The RobProof demo is a controlled Testnet demonstration of the same broad failure class. It is not a replay of the Bankr incident.
