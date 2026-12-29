# Security policy

RobProof runs on Stellar Testnet. It has Soroban contracts, a Node.js API, an AI agent and a browser app.

## Reporting a vulnerability

Report it privately with **Report a vulnerability** in this repository's **Security** tab (GitHub Security Advisories). Please don't open a public issue until a fix is out.

Tell us:

- the part it affects, with the commit or the contract ID
- what an attacker could do, and what they need for it
- the shortest way to see it happen, or a transaction link

Leave out secret keys, seed phrases and personal data, and don't use or keep anything that belongs to someone else while you look into it.

We answer every report, work out which versions it affects, and agree with you when to publish it.

## Where the rules are enforced

| Rule | Enforced by |
|---|---|
| An agent stays inside its limit, waiting time and approved wallets | `PolicyGuard` contract |
| A new owner starts with no agents: every earlier allowance ends when a vault changes hands | `PolicyGuard` contract |
| A swap needs a price that is neither old nor dated in the future | `PolicyGuard` contract |
| Only payments the owner signed can leave a locked vault, for 90 days at most | `SignedVault` contract |
| A payment receipt works once, and only for the agent that paid | API |
| Only a vault's owner can run our agent on it. This is checked again just before each run | API, from the ledger |
| Visitors share a daily number of main AI runs, and each has their own limit | API |

A vault keeps the contract build it was made from. [Proof](README.md#proof) lists the current builds and the transactions that test them.
