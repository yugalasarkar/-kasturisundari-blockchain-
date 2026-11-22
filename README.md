# KasturiChain (`Chain ID 108108`)

Sovereign Layer-1 EVM blockchain running **Hyperledger Besu QBFT** (`4s` block time, native currency **NILA**, zero-gas authorized publisher heritage certification, and standard `1000 wei` network fee for public transactions).

## Live Network Endpoints

- **Chain ID:** `108108` (`0x1a64c`)
- **Consensus:** QBFT (`zeroBaseFee: true`, `--min-gas-price=0`)
- **Public RPC:** `https://rpc.yugala.org`
- **Satya Explorer & Heritage Registry:** `https://satya.yugala.org`
- **Yugala NFT Market:** `https://nft.yugala.org`
- **Yugala Exchange (DEX):** `https://dex.yugala.org`
- **Genesis Hash:** `0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985`

## Core Deployed Contracts

| Contract | Purpose | Address |
| --- | --- | --- |
| `YugalaRegistry` | Publisher-only sacred heritage & research registry | `0x08a6268decac45231f086b13bdc2425f2c22f874` |
| `GitaEdition` | On-chain Śrīmad Bhagavad Gītā (701 Sanskrit ślokas + Cover NFT #1) | `0xc29188a6e34c549138a198e6e31e9a2910b2cfba` |
| `YugalaMarket` | Non-custodial fixed-price ERC-721 market in NILA | `0x6484d3e113be9dea6532b9d2d2a8693b930841c2` |
| `YugalaCollectibles` | Open community ERC-721 collectible minter | `0x138dbe2fdd61a88819132183b53c7fdc71e9d677` |
| `WrappedNILA` (`WNILA`) | 1:1 wrapped native NILA ERC-20 | `0x4D1a1Fa4D1671884C660A0f126aB67Bf78120A06` |
| `UniswapV2Factory` | AMM pair factory (`feeTo = 0x0`) | `0x624913BD5556a93640eF0DB40dFca7b4d474B2fA` |
| `UniswapV2Router02` | AMM swap & liquidity router | `0x6E766DdAE499952539a1965598b64543e8EAefC1` |

## Repository Structure

- [`node/`](./node): Docker Compose bundle to run a synced KasturiChain full observer node (`http://127.0.0.1:8545`).
- [`satya/`](./satya): Smart contracts (`YugalaRegistry`, `GitaEdition`, `YugalaMarket`, `YugalaCollectibles`), Satya Explorer, Heritage Registry, NFT Market, RPC fee admission proxy, and SQLite ledger indexer.
- [`dex/`](./dex): `WrappedNILA` contract and Yugala Exchange AMM web application.

## Run a Full Observer Node (Docker)

```bash
cd node
mkdir -p data
docker compose up -d
./verify.sh
```
