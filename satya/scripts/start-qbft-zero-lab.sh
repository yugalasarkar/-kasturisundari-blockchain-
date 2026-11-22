#!/usr/bin/env bash
# Run as an operator on a Docker host. Test chain and all RPC ports are isolated.
set -euo pipefail

: "${LAB_FUNDED_ADDRESS:?Set the public address of a throwaway funded test signer}"
: "${LAB_SECOND_ADDRESS:?Set the public address of a second throwaway signer}"
[[ $LAB_FUNDED_ADDRESS =~ ^0x[0-9a-fA-F]{40}$ && $LAB_SECOND_ADDRESS =~ ^0x[0-9a-fA-F]{40}$ ]]
lab_root=${LAB_ROOT:-"$HOME/satya-qbft-zero-lab"}
image=hyperledger/besu@sha256:4fd2ba40f0d65917bcb3abd9af60673946f66dee2ecb1b87f7cdfa6a30fe458d
chain=9208108
subnet=172.29.188
network=satya-qbft-zero-lab
docker=(sudo -n docker)

if "${docker[@]}" network inspect "$network" >/dev/null 2>&1; then
  printf 'Lab network already exists. Reuse its current RPC endpoints.\n' >&2
  exit 1
fi
umask 077
mkdir "$lab_root"
cat >"$lab_root/operator.json" <<JSON
{
  "genesis": {
    "config": {
      "chainId": $chain,
      "londonBlock": 0,
      "shanghaiTime": 0,
      "cancunTime": 0,
      "pragueTime": 0,
      "zeroBaseFee": true,
      "qbft": {"blockperiodseconds": 5, "epochlength": 30000, "requesttimeoutseconds": 10}
    },
    "nonce": "0x0",
    "timestamp": "0x0",
    "gasLimit": "0x1c9c380",
    "difficulty": "0x1",
    "mixHash": "0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365",
    "coinbase": "0x0000000000000000000000000000000000000000",
    "alloc": {
      "${LAB_FUNDED_ADDRESS#0x}": {"balance": "1000000000000000000000"},
      "${LAB_SECOND_ADDRESS#0x}": {"balance": "1000000000000000000000"}
    }
  },
  "blockchain": {"nodes": {"generate": true, "count": 4}}
}
JSON

"${docker[@]}" run --rm --user "$(id -u):$(id -g)" -v "$lab_root:/lab" "$image"   operator generate-blockchain-config --config-file=/lab/operator.json --to=/lab/generated --private-key-file-name=key
"${docker[@]}" network create --subnet "$subnet.0/24" "$network" >/dev/null

python3 - "$lab_root" "$subnet" <<'PY'
import json
import pathlib
import shutil
import sys
root, subnet = pathlib.Path(sys.argv[1]), sys.argv[2]
keys = sorted((root/'generated/keys').iterdir())
assert len(keys) == 4
for index, key in enumerate(keys, 1):
    node = root/f'node-{index}'
    node.mkdir(mode=0o700)
    shutil.copy2(key/'key', node/'key')
    peers = []
    for number, other in enumerate(keys, 1):
        if index != number:
            public = (other/'key.pub').read_text().strip().removeprefix('0x')
            peers.append(f'enode://{public}@{subnet}.{10+number}:30303')
    (node/'static-nodes.json').write_text(json.dumps(peers))
PY

for index in 1 2 3 4; do
  "${docker[@]}" run -d --restart unless-stopped --name "$network-$index" --network "$network"     --ip "$subnet.$((10 + index))" --user "$(id -u):$(id -g)"     -v "$lab_root/node-$index:/data" -v "$lab_root/generated/genesis.json:/genesis.json:ro"     -p "127.0.0.1:$((19844 + index)):8545" "$image"     --data-path=/data --genesis-file=/genesis.json --p2p-host="$subnet.$((10 + index))"     --min-gas-price=0 --nat-method=NONE --discovery-enabled=false --rpc-http-enabled --rpc-http-host=0.0.0.0     --rpc-http-api=ETH,NET,WEB3,QBFT --host-allowlist=localhost,127.0.0.1 >/dev/null
done
printf 'QBFT lab chain %s is bound to 127.0.0.1:19845–19848\n' "$chain"
