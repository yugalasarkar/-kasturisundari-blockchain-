# KasturiChain Mantra v4 & Kānhā (Sitavani v1)
## Technical Whitepaper: Post-Quantum Archival Consensus and Non-Transformer Continual Vedic Language Architecture

**Live Network & Verification Endpoints:** `https://satya.yugala.org/mantra` · `https://satya.yugala.org/market` · `https://dex.yugala.org`  
**Open-Source Repository:** `https://github.com/yugalasarkar/-kasturisundari-blockchain-`

---

## 1. Abstract & Motivation

Long-term preservation of classical Sanskrit manuscripts, philosophical texts, and scholarly editions faces two compounding structural vulnerabilities:

1. **Fragility of Off-Chain Digital Archives:** Traditional digital libraries store plain text and scans on centralized HTTP hosts or unpinned URIs. When domains expire or servers migrate, content hashes linger on-chain without recoverable text.
2. **Cryptographic Obsolescence ("Harvest Now, Forge Later"):** Classical blockchains secured solely by 256-bit elliptic-curve signatures (ECDSA / secp256k1) cannot guarantee authenticity over 50–100+ year archival horizons once fault-tolerant quantum computers execute Shor's algorithm.
3. **Compute & Attention Bottlenecks in Domain AI:** Standard Transformer LLMs rely on quadratic `O(N²)` attention and growing KV-caches, locking domain-specific language models for Sanskrit and Vedic corpora behind expensive proprietary GPU clusters instead of lightweight local institutional CPU servers.

**Yugala / KasturiChain** addresses all three together through two integrated open-source systems running live in production:
- **Mantra v4 (`mantra-v3`):** A post-quantum hybrid Layer-1 BFT archival blockchain storing complete UTF-8 texts byte-for-byte in consensus state, coupled with **Dhana Wallet** (`Chrome / Edge / Firefox / Web PWA`).
- **Kānhā (`Sitavani v1`):** A non-Transformer language and continual memory engine trained from scratch on Vedic and general corpora, compiled to pure `C++20` (`AVX2/AVX-512` `int8`) for zero-GPU execution.

---

## 2. Pillar I — Mantra v4 Post-Quantum Archival Ledger

### 2.1 Hybrid Cryptography & Post-Quantum Transport
Every account (`निल१...`), consensus vote, and user transaction enforces dual orthogonal signatures across classical and lattice-based standards (`panini/wallet.cjs`, `dhana-wallet/src/crypto.js`):

| Layer | Primitive | Size / Parameters | Purpose |
| :--- | :--- | :--- | :--- |
| **Account Identity** | `निल१` + `SHA3-256` | 64-hex digest over DER SPKI bundle | Domain-separated key binding (`KasturiChain/सूत्र/account/v1`) |
| **Classical Signature** | `Ed25519` | 64-byte signature | High-speed deterministic verification & legacy lattice fallback |
| **Post-Quantum Signature** | `NIST FIPS 204 ML-DSA-65` | 3,309-byte signature | Quantum-resistant authentication (`256-bit` category lattice security) |
| **Transport Encryption** | `TLS 1.3 + X25519MLKEM768` | Hybrid ECDHE + ML-KEM | Harvest-resistant node-to-node BFT & API transport (`node.cjs`) |
| **Client Keystore** | `scrypt` + `AES-256-GCM` | `N=65536, r=8, p=2` | Local encrypted browser/CLI `key.json` with zero key exfiltration |

Canonical JSON serialization (`canonical()`, depth-bounded, strictly ordered object keys, strict domain prefixes such as `KasturiChain/सूत्र/transaction/v1`) guarantees cross-runtime byte equivalence between Node.js (`node:crypto`) and browser WebCrypto/Noble implementations.

### 2.2 Consensus, Liveness & Independent Verification Nodes
- **BFT Quorum Consensus (`bft.cjs`):** 4 validators (`threshold = 3/4`) run deterministic round-robin proposal with `roundTimeout`-bounded view changes (`BFT_PROPOSAL`, `BFT_PREVOTE`, `BFT_PRECOMMIT`) and dual Ed25519 + ML-DSA-65 quorum certificates.
- **Fast Deterministic State Checkpoints (`store.cjs`):** Every 500 blocks, `NodeStore` commits an atomic local SQLite `ledger_checkpoint` verified against the state codec root (`Digest`), cutting cold node startup from linear block replay to `<1s` while preserving full genesis-to-tip verifiability.
- **External Institution Nodes (`docker-observer`):** Any university, library, or archival partner can launch a standalone Docker observer node synchronized over HTTPS against `https://satya.yugala.org/mantra-api`, verifying pinned SHA-256 bootstrap files (`journal.json`, `policy.json`, `edition-seed.sqlite`) and independently validating every BFT block signature and stored edition.

### 2.3 Sustainable Native On-Chain Text Storage (`editions.cjs`)
Unlike EVM chains that emit hashes and rely on external URLs, Mantra splits UTF-8 texts along strict codepoint boundaries (`splitUtf8`) directly into verified consensus state:
- **Chunk Granularity:** `MAX_CHUNK_BYTES = 7 KiB` per transaction (`MAX_ENVELOPE_BYTES = 32,000` bytes).
- **Capacity Bounds:** Up to `32,768` chunks (`128 MiB` UTF-8) per edition (`MAX_EDITION_CHUNKS`).
- **Incremental Binary Merkle Accumulator (`appendChunk`):** Each chunk computes `Mantra/Satya/text-chunk/v1` and folds paired peaks via `Mantra/Satya/text-node/v1` into a canonical `textRoot` (`Mantra/Satya/text-root/v1`). Once sealed (`edition-seal`), text chunks become permanently immutable and can be streamed directly from any node at `/v1/editions/<id>/text`.
- **Storage Sustainability:** Consensus bounds (`MAX_COMMANDS = 16`, `MAX_BYTES = 160 KB` per block, SQLite WAL indexing, bounded pending queues, and zero gas auction bloat) keep full node storage predictable (~`183 MB` canonical Sanskrit seed + linear ~`1.9 GB` block ledger across >106,000 blocks).

### 2.4 Proof of Ṛta & Deterministic Applications
- **Proof of Ṛta (`rta-native.cjs`):** Epoch-based participation requires a `100 NILA` bond and deterministic 4-chunk Merkle inclusion samples from the canonical Akshara corpus (`root: 0x3767c42f...`) combined with sequential work verification. Native supply is capped strictly at `21,000,000 NILA` (`MAX_LOCKED`, `20,000,000 NILA` mining allocation over multi-century horizon).
- **Sūtra Deterministic VM (`language.cjs`):** Stack- and loop-bounded smart-contract language authored in normalized Unicode Devanāgarī Sanskrit keywords (`संविदा`, `नियमः`, `आवश्यकम्`).
- **Mantra v4 Native Market & AMM (`market-dex.cjs`):** Atomic fixed-price NFT transfers (`nft-list`, `nft-cancel`, `nft-buy`) and constant-product AMM liquidity (`dex-token-create`, `dex-pool-create`, `dex-swap`) operating natively under `Ed25519 + ML-DSA-65` with exact `NILA` escrow conservation invariants.

---

## 3. Pillar II — Kānhā (`Sitavani v1`) Vedic & Continual Language Architecture

Developed from first principles inside `kanha_v1.2` with **0% Transformer `Q·K^T` softmax self-attention** and **0% borrowed model weights**:

1. **`DeltaStateMixer` (`O(N)` Train / `O(1)` Inference):** Chunked parallel GPU training (`FP16` AMP on `2× Tesla T4`) algebraically equivalent to constant-memory `O(1)` recurrence at inference time (zero KV-cache growth across long textual analyses).
2. **`DeepSeekMoEBlock`:** 1 shared SwiGLU expert paired with Top-2 routed fine-grained SwiGLU experts using auxiliary-loss-free dynamic bias balancing.
3. **`5M-HDC + Titans` Continual Memory Bridge:**
   - `5,000,000`-dimensional Sparse Cortical Hyperdimensional Computing (`k = 10,000` active bits, `0.2%` sparsity, `1.25 MB` 2-bit working bundle, 64-byte SimHash `POPCNT` two-stage exact retrieval).
   - `TitansMemoryModule`: Single-pass surprise-gated associative fast-weight updates allowing CPU assimilation of newly archived Sanskrit editions without overwriting base weights.
4. **Reasoning & Pure CPU Runtime:** Multi-Token Prediction (`MTP`), silent recurrent latent thinking refinement, `GRPO` verification, and native **`C++20` (`AVX2/AVX-512` `int8`)** binary inference (`0% GPU required` for partner libraries and universities).
