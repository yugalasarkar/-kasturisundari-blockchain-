# KasturiChain Mantra — Independent Observer & Archive Node (Docker)

Run a **full cryptographically verifying Mantra v3/v4 Observer & Scripture Archive Node** at any university, library, research lab, or independent server.

Your node does **not** trust any upstream API summary:
1. It downloads `journal.json`, `policy.json`, and `edition-seed.sqlite` and verifies pinned SHA-256 digests (`e01f600d...`, `f5acf79c...`, `26c42c92...`).
2. It verifies every BFT quorum block certificate (**Ed25519 + NIST FIPS 204 ML-DSA-65**, 3/4 threshold) and every deterministic state transition from cutover onward, storing the full verified ledger and all on-chain Sanskrit texts locally in SQLite.

## Quick Start (One Command)

```bash
git clone https://github.com/yugalasarkar/-kasturisundari-blockchain-.git
cd -kasturisundari-blockchain-/mantra-v3/docker-observer
docker compose up -d
```

Watch sync logs:
```bash
docker compose logs -f
```

Query your independent local archive node:
```bash
# Node height, protocol version (v4), network ID, and state root
curl http://127.0.0.1:29055/v1/status

# All verified Satya records & native edition IDs
curl http://127.0.0.1:29055/v1/satya/records

# Download any complete UTF-8 scripture directly from your own local verification database
curl http://127.0.0.1:29055/v1/editions/<EDITION_ID>/text

# Verify live native NFT Market & AMM DEX state
curl http://127.0.0.1:29055/v1/market
curl http://127.0.0.1:29055/v1/dex
```

## Joining as an External BFT Validator (Partner Institutions)
Universities, archives, and research partners wishing to hold one of the consensus validator seats can generate a hybrid post-quantum validator keypair (`node panini/cli.cjs keygen`), share only their **public** `निल१...` identity + `keys` (`ed25519` + `ml-dsa-65`), and peer over **TLS 1.3 `X25519MLKEM768`**.
