# KasturiChain (`Mantra v4` · Post-Quantum Layer 1)

Sovereign post-quantum Layer-1 blockchain running **KasturiChain Mantra v4** (with Viśākhā Sakhī Saṁvat / `yugala_ephemeris` astronomical anchoring & `v5` upgrade candidate):
- **Post-Quantum Consensus & Signatures:** Hybrid `Ed25519 + NIST FIPS 204 ML-DSA-65` dual-signature accounts (`निल१…`), 4-validator BFT finality (`threshold = 3`), and `TLSv1.3 + X25519MLKEM768` transport.
- **Deterministic Vedic Astronomy (`VR` Ephemeris):** Built-in `yugala_ephemeris.wasm` (`vr-time.cjs`) indexing blocks in `api-bridge.cjs` with Viśākhā Sakhī Saṁvat calendar metadata (`vr_year`, `chandra_masa`, `tithi`, `nakshatra`, `vara`, `ghati`), sealing edition manifests with deterministic cosmic timestamps (`editions.cjs`), and anchoring Proof of Ṛta epochs to Saṅkrānti cycles (`rta-native.cjs`).
- **Native Satya Scripture Storage (`satya.yugala.org`):** Full UTF-8 Devanāgarī / Bengali / IAST text verification and native Satya NFTs on-chain.
- **Dhana Wallet (`dhana-wallet/` `v1.2.3`):** Client-side MV3 browser wallet extension & Web PWA (`Ed25519 + ML-DSA-65`, `AES-256-GCM + scrypt`), supporting >10 MB streamed book publishing without `chrome.storage.session` overflow and session persistence during uploads.
- **Independent Docker Observer (`mantra-v3/docker-observer/`):** Verifying read-only archive node with pinned SHA-256 bootstrap artifacts and fast checkpoint snapshot support (`restart: unless-stopped`).

## Repository Structure

- [`mantra-v3/`](./mantra-v3): KasturiChain Mantra v4/v5 core (`panini/` consensus, `vr-time.cjs`, `yugala_ephemeris.wasm`, `editions.cjs`, `rta-native.cjs`, `language.cjs`, `docker-observer/`), contracts (`contracts/`), migration (`migration/`), and tests (`test/`).
- [`dhana-wallet/`](./dhana-wallet): **Dhana Wallet (`धना` v1.2.3)** browser extension (`Chrome`, `Brave`, `Edge`, `Firefox`) & Web PWA source.
- [`satya/`](./satya): Satya Explorer, Heritage Registry (`/mantra`), Web Wallet launcher (`/wallet`), VR timestamps, and browser publishing (`/publish`).
- [`node/`](./node) & [`dex/`](./dex): Archived Besu `108108` observer bundle & Yugala DEX contracts/UI.

## Quick Verification

```bash
cd mantra-v3
npm install
npm test

cd ../dhana-wallet
npm install
npm test
```
