# KasturiChain Mantra v4 & Kānhā (Sitavani v1)
## Research, Decentralization, Audit & Archival Grant Budget Plan (12-Month Milestone Roadmap)

This plan outlines concrete, milestone-driven expenditure for external multi-institution decentralization, independent post-quantum cryptographic auditing, rare Sanskrit manuscript digitization, and Kānhā open CPU research releases.

**Live Production Proof:**  
- **Mantra v4 Network & Explorer:** `https://satya.yugala.org/mantra`  
- **Independent Docker Observer Kit:** `mantra-v3/docker-observer/`  
- **Browser Wallet (Chrome / Firefox / Web PWA):** `https://satya.yugala.org/wallet` (`Dhana Wallet v1.1.0`)  
- **Source Code:** `https://github.com/yugalasarkar/-kasturisundari-blockchain-`

---

## 1. Summary Budget (12 Months)

| Work Package | Scope | Timeline | Target Cash Budget | Compute Credits Track |
| :--- | :--- | :--- | ---: | :--- |
| **WP1: Multi-University & Library Node Network** | Independent external Observer & BFT Validator deployments across partner institutions | Months 1–3 | **$4,800** | Covered via AWS/GCP startup credits where applicable |
| **WP2: Independent Post-Quantum Security Audit** | Formal third-party review of `ML-DSA-65 + Ed25519`, canonical serializer, `X25519MLKEM768` TLS & Dhana Wallet keystore | Months 2–5 | **$18,000** | — |
| **WP3: Heritage Manuscript Digitization & Archival** | Scholarly collation, UTF-8 verification, Merkle anchoring & on-chain publishing of rare Veda / Purana / Itihasa collections | Months 3–10 | **$12,000** | — |
| **WP4: Kānhā (`Sitavani v1`) Open Benchmarks & Inference** | Scaling `DeltaStateMixer + 5M-HDC + Titans` Sanskrit benchmarks, Chandas verification & public `C++20` CPU releases | Months 4–12 | **$12,000** | Supplemented by GCP AI / AWS Activate / Lambda credits |
| **Total 12-Month Allocation** | | | **$46,800** | *(Can start incrementally from a $10k–$25k WP1+WP2 Phase 1 grant)* |

---

## 2. Detailed Breakdown by Work Package

### WP1 — External Independent Node Decentralization ($4,800)
*Goal: Eliminate single-host reliance by deploying verifiable external observer and partner validator nodes.*
- **Deliverables:**
  - Public SHA-256 verified bootstrap mirrors (`journal.json`, `policy.json`, `edition-seed.sqlite`) and `docker-observer` compose kit (`COMPLETED & LIVE`).
  - Onboarding documentation and dedicated NVMe node stipends (`~$80/node/month × 5 external partner servers × 12 months`) across independent university departments, digital archives, and community stewards.
  - Automated multi-peer P2P health dashboard and snapshot integrity verifier.
- **Verification Criteria:** >= 3 geographically and organizationally distinct independent hosts synchronizing live Mantra v4 blocks and serving `/v1/editions/<id>/text`.

### WP2 — Independent Post-Quantum Cryptographic & Wallet Audit ($18,000)
*Goal: Independent verification before institutional archival expansion.*
- **Audit Target Surface:**
  - Signature & domain canonicalization: `panini/wallet.cjs`, `panini/format.cjs`, `dhana-wallet/src/crypto.js` (`Ed25519` + `ML-DSA-65` boundary checks, SPKI parsing, nonce replay protection).
  - BFT quorum & state transition safety: `panini/bft.cjs`, `panini/editions.cjs` (UTF-8 chunking + Merkle peak bounds), `panini/market-dex.cjs` (conservative NILA escrow checks).
  - Browser extension isolation: `dhana-wallet` MV3 content/background bridge, `scrypt` + `AES-256-GCM` keystore encryption, approval window origin checks.
- **Deliverables:** Publicly published audit report, remediation commits, and expanded adversarial fuzz tests.

### WP3 — Rare Sanskrit Manuscript Digitization & On-Chain Archival ($12,000)
*Goal: Expand permanent on-chain verifiable literary holdings.*
- **Breakdown:**
  - Manuscript transcription, Sanskrit proofreading (`Devanāgarī` & IAST NFC normalization), and bibliographic metadata curation: **$8,500** (`~10` full classical texts / editions at rigorous scholarly review standards).
  - Storage & node archival overhead for replicated multi-chunk ingestion and high-resolution cover/foliation metadata checksums: **$3,500**.
- **Deliverables:** All curated texts published permanently via `edition-open/chunk/seal` + `satya-publish`, independently downloadable via `https://satya.yugala.org/mantra` and any partner `docker-observer` instance.

### WP4 — Kānhā (`Sitavani v1`) Open Sanskrit Research & CPU Release ($12,000 + Cloud Credits)
*Goal: Deliver reproducible, zero-GPU open benchmarks tying archived Mantra editions to continual CPU language retrieval.*
- **Breakdown:**
  - Dataset curation & deterministic Chandas / Vyākaraṇa evaluation suites built directly over verified Satya on-chain editions: **$5,000**.
  - Engineering sprints for `TitansMemoryModule` ingestion hooks directly consuming `/v1/editions/<id>/text` and quantized `C++20` packaging (`AVX2/ARM NEON`): **$7,000**.
  - GPU training runs (`DeltaStateMixer + MoE`): targeted via **Cloud AI Credits** (Google Cloud for Startups AI Tier / AWS Activate / Lambda Research Grants) to avoid cash burn.
- **Deliverables:** Reproducible open benchmark report, `Titans + 5M-HDC` ingestion bridge from Mantra observer nodes, and standalone CPU inference package.

---

## 3. Staged Entry (If Starting With a Smaller Initial Grant: $5k–$20k)

1. **Micro-Grant Stage ($5,000 – $10,000):** Funds **WP1 + Initial Cryptographic Peer Review** (onboard 3 external archival nodes + targeted audit of `wallet.cjs`, `editions.cjs`, and `crypto.js`).
2. **Core Infrastructure / Humanities Stage ($20,000 – $50,000):** Completes full **WP2 Security Audit** + **WP3 Rare Text Archival Batches** + **WP4 Open CPU Ingestion**.
