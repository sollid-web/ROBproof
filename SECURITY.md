# Security Policy

## Scope and deployment status

RobProof contains Soroban contracts, a Node.js API, an agent runner and a browser client. The committed proof artifacts document specific Stellar Testnet deployments; they are historical evidence, not a third-party audit and not proof that the current source has been deployed.

The project is a Testnet demonstration. Do not deposit real or production funds. Contract changes require new Wasm builds and deployments; existing contract instances do not inherit source changes.

## Reporting a vulnerability

Report suspected vulnerabilities privately through GitHub's **Report a vulnerability** action in the repository's Security tab (GitHub Security Advisories). Do not open a public issue or publish exploit details before a fix is available.

Include the affected component and commit or contract ID, impact and prerequisites, and a minimal reproduction or transaction link where safe. State whether the issue affects current source, a historical Testnet deployment, or both.

Do not include secrets, seed phrases, private keys or personal data. Do not access, alter or retain assets or data belonging to others while investigating.

## Response expectations

Maintainers will acknowledge reports as soon as practical, assess severity and affected versions, and coordinate remediation and disclosure with the reporter. No response or remediation SLA is guaranteed.

## Security limitations

- The project has not undergone an independent security audit.
- Testnet proof runs are not a substitute for adversarial review or production monitoring.
- The API replay store is file-backed and requires persistent storage at `DATA_DIR`; the documented deployment is single-replica.
- The server's per-IP daily AI quota is in-memory and resets when the process restarts.
- Contract protections apply only to vault instances deployed from the corresponding fixed Wasm build. Existing instances must be redeployed or migrated as appropriate.
