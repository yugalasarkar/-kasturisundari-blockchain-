#!/usr/bin/env bash
set -euo pipefail

RPC="${1:-http://127.0.0.1:8545}"
EXPECTED_GENESIS="0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985"

call() {
  curl -sS -X POST "$RPC" -H "Content-Type: application/json" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"
}

CHAIN=$(call eth_chainId '[]')
GENESIS=$(call eth_getBlockByNumber '["0x0",false]')
PEERS=$(call net_peerCount '[]')
HEAD=$(call eth_blockNumber '[]')
PUBLIC_HEAD=$(curl -sS -X POST https://rpc.yugala.org -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}')

python3 - "$CHAIN" "$GENESIS" "$PEERS" "$HEAD" "$PUBLIC_HEAD" "$EXPECTED_GENESIS" << 'PY'
import json, sys

chain = json.loads(sys.argv[1])["result"]
genesis = json.loads(sys.argv[2])["result"]
peers = json.loads(sys.argv[3])["result"]
head = json.loads(sys.argv[4])["result"]
pub = json.loads(sys.argv[5])["result"]
expected = sys.argv[6]

cid = int(chain, 16)
assert cid == 108108, f"Unexpected chainId: {cid}"
assert genesis["hash"].lower() == expected.lower(), f"Genesis mismatch: {genesis['hash']}"

print(f"Chain ID     : {cid}")
print(f"Genesis Hash : {genesis['hash']} (verified)")
print(f"Connected    : {int(peers, 16)} peer(s)")
print(f"Local Block  : {int(head, 16)}")
print(f"Public Block : {int(pub, 16)}")
PY
