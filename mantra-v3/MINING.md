# Proof of Ṛta · Public Mining Kit (Mantra v3)

Anyone holding at least **100 NILA** for the Proof of Ṛta bond can participate in Akshara consensus challenges and earn native NILA block rewards using the multi-peer public bridge (`https://satya.yugala.org/mantra-api`).

## 1. Prerequisites
- **Node.js v24+** (`node:crypto` Ed25519 + ML-DSA-65 hybrid signatures)
- A Mantra v3 wallet (`key.json` + `key.pass`) — create or export one inside **[Dhana Wallet](https://satya.yugala.org/wallet)**
- At least **100 NILA** in your `निल१...` account (posted automatically with `--auto-bond`, or manually via Dhana Wallet → **Ṛta** tab)

## 2. Download the Akshara Corpus (`~247 KB`)
```bash
curl -LO https://satya.yugala.org/downloads/akshara-corpus.zip
unzip -q akshara-corpus.zip -d ./akshara-data
```

Verify `manifest.json` root matches:
`0x3767c42f4b69b61653866d82f18dde3165f4ce18e81ebf42ccc3314175131ecc`

## 3. Start Mining
```bash
npm install
node panini/rta-miner.cjs \
  --node https://satya.yugala.org/mantra-api \
  --key ./key.json \
  --passphrase-file ./key.pass \
  --corpus ./akshara-data/corpus \
  --auto-bond
```

### Multi-Peer Broadcast
`https://satya.yugala.org/mantra-api` fans out `POST /v1/transactions` across all active BFT validator peers in parallel and indexes finalized blocks and receipts into persistent SQLite (`GET /v1/peers`, `GET /v1/history`, `GET /v1/tx`, `GET /v1/block`).
