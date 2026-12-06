# KasturiChain (`Mantra v3` · Post-Quantum Layer 1)

Sovereign post-quantum Layer-1 blockchain running **KasturiChain Mantra v3**:
- **Post-Quantum Consensus & Signatures:** Hybrid `Ed25519 + NIST FIPS 204 ML-DSA-65` dual-signature accounts (`निल१…`), 4-validator BFT finality (`threshold = 3`), and `TLSv1.3 + X25519MLKEM768` transport.
- **Native Proof of Ṛta (`NILA`):** Akṣara corpus Merkle sampling + sequential PoW with bounded `20,000,000 NILA` 500-year emission schedule.
- **Native Satya Scripture Storage (`satya.yugala.org`):** Full UTF-8 Devanāgarī / IAST text verification and native Satya NFTs on-chain.
- **Dhana Wallet (`dhana-wallet/`):** Client-side MV3 browser wallet extension & Web Wallet (`Ed25519 + ML-DSA-65`, `AES-256-GCM + scrypt`).

## Repository Structure

- [`mantra-v3/`](./mantra-v3): KasturiChain Mantra v3 core (`panini/` consensus, ledger, `rta-native`, `rta-miner`, `editions`, `legacy-cutover`), Solidity emission/legacy contracts (`contracts/`), migration verification (`migration/`), and automated test suite (`test/`).
- [`dhana-wallet/`](./dhana-wallet): **Dhana Wallet (`धना`)** browser extension (`Chrome`, `Brave`, `Edge`, `Firefox`) & Web PWA source.
- [`satya/`](./satya): Satya Explorer, Heritage Registry (`/mantra`), Web Wallet launcher (`/wallet`), and browser publishing (`/publish`).
- [`node/`](./node) & [`dex/`](./dex): Archived Besu `108108` observer bundle & Yugala DEX contracts/UI.

## Quick Verification

```bash
cd mantra-v3
npm install
npm test
```
