# KasturiChain · Proof of Ṛta

Proof of Ṛta adds claim-based native NILA issuance and contract-managed QBFT rotation at a scheduled height. The repository contains the Solidity contracts, a Node.js miner, a reproducible Besu patch, genesis tooling and a four-validator rehearsal.

**Production status.** Proof of Ṛta v3 activated at block 160,000. The live engine uses the prior runtime pinned in the active configuration. This workspace includes a gas-optimized verifier candidate, hybrid release attestation checks and hybrid HTTPS for operator CLIs. The production chain was inspected read-only for this revision. Further engine changes require an audited state-preserving migration.

## Verify locally

Node.js 24, Docker Compose, GitHub source access and the distribution image are required for the full rehearsal.

```sh
npm ci
npm test
./besu/build.sh
npm run lab
```

`npm run lab -- --stock-regression` reproduces the stock-client scheduling problem. The regular run launches stock validators on an isolated chain, deploys and bonds the contracts on it, then rolls the patched image and future configuration one node at a time with the original data directories. It checks an idle window with zero issuance, a paid proof claim, historical balances and bytecode, and actual QBFT signatures. Its output file is under `lab/work/`. Each run uses its own Compose project, ports, disposable keys and data.

## Files

- [Architecture, formulas and security assumptions](docs/architecture.md)
- [Mainnet rollout and abort procedure](docs/runbook.md)
- [Verification report](docs/verification.md)
- [Hybrid cryptography and production security](docs/security.md)
- [Gas measurements and fee model](docs/gas.md)
- [Mantra Sanskrit engine and certified migration rehearsal](docs/mantra.md)
- [Mantra live-state inventory, archive, Satya storage and migration rehearsal](docs/mantra-migration.md)
- [Solidity contracts](contracts)
- [Production genesis captured before the upgrade](config/mainnet.genesis.original.json)
- [Maximum per-block budget in wei from activated height 160,000](config/emission-at-160000.csv)
- [Besu height-scheduling patch](besu/qbft-height-transitions.patch) and [claim issuance processor](besu/java/RtaClaimRewardProcessor.java)

The production-address-bearing `genesis.json` comes from `npm run upgrade:prepare` after it verifies real deployment transactions and the bonded roster on an unactivated network. The initial activation commands are guarded on the live chain. `npm run upgrade:verify` checks both release signatures, then boots two disposable Besu processes and compares their complete block-0 JSON-RPC headers.
