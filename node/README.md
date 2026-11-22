# KasturiChain Full Observer Node (Docker)

Run a full read-and-verify mirror of **KasturiChain (`Chain ID 108108`, QBFT)** in the background using Docker. Your node syncs every finalized block, smart contract, and on-chain scripture edition directly from the canonical network and exposes a local JSON-RPC endpoint at `http://127.0.0.1:8545`.

## Requirements

- Docker Engine + Docker Compose v2 (`docker compose`)
- ~2 GiB RAM allocated to the JVM (`1550m` limit) and ~10 GiB free disk space

## Quick Start

```bash
mkdir -p data
docker compose up -d
```

Because `restart: unless-stopped` is configured, the node runs continuously in the background and starts automatically after reboots once Docker is enabled.

## Verify Synchronization

Wait 15–30 seconds for the JVM to boot and connect to the network, then run:

```bash
chmod +x verify.sh
./verify.sh
```

You should see `Chain ID : 108108`, verified genesis hash `0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985`, at least `1 peer(s)`, and `Local Block` catching up to `Public Block`.

## Useful Commands

```bash
docker compose logs -f          # Follow live sync logs
docker compose ps               # Check container status and health
docker compose down             # Stop the node (data stays in ./data)
```

## Security Notes

- The local JSON-RPC port is bound exclusively to `127.0.0.1:8545`.
- This node runs as a non-validating full observer (`ETH,NET,WEB3`): it verifies every block and state root against the canonical QBFT validator set without holding validator signing keys.
