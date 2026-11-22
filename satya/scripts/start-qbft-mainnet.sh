#!/usr/bin/env bash
set -euo pipefail

: "${OPERATOR_ADDRESS:?Set the public address of the temporary deployer}"
[[ $OPERATOR_ADDRESS =~ ^0x[a-fA-F0-9]{40}$ ]]
publisher=0xe01262D7D8E37c6BF36d6B52B2acf469B165a417
[[ ${OPERATOR_ADDRESS,,} != ${publisher,,} ]]
root=${KASTURI_CHAIN_ROOT:-"$HOME/kasturi-qbft-mainnet"}
image=hyperledger/besu@sha256:4fd2ba40f0d65917bcb3abd9af60673946f66dee2ecb1b87f7cdfa6a30fe458d
network=kasturi-qbft-mainnet
subnet=172.29.186
docker=(sudo -n docker)
if "${docker[@]}" network inspect "$network" >/dev/null 2>&1; then
  echo "This network already exists. Reuse its persistent nodes." >&2
  exit 1
fi
umask 077
mkdir "$root"
timestamp=$(date +%s)
cat >"$root/operator.json" <<JSON
{
  "genesis": {
    "config": {
      "chainId": 108108,
      "londonBlock": 0,
      "shanghaiTime": 0,
      "cancunTime": 0,
      "pragueTime": 0,
      "qbft": {
        "blockperiodseconds": 4,
        "epochlength": 30000,
        "requesttimeoutseconds": 12
      }
    },
    "nonce": "0x0",
    "timestamp": "$(printf '0x%x' "$timestamp")",
    "gasLimit": "0x1c9c380",
    "difficulty": "0x1",
    "mixHash": "0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365",
    "coinbase": "0x0000000000000000000000000000000000000000",
    "alloc": {
      "${publisher#0x}": {"balance": "999999000000000000000000"},
      "${OPERATOR_ADDRESS#0x}": {"balance": "1000000000000000000"}
    }
  },
  "blockchain": {"nodes": {"generate": true, "count": 4}}
}
JSON
"${docker[@]}" run --rm --user "$(id -u):$(id -g)" -v "$root:/chain" "$image"   operator generate-blockchain-config --config-file=/chain/operator.json --to=/chain/generated --private-key-file-name=key
"${docker[@]}" network create --subnet "$subnet.0/24" "$network" >/dev/null

python3 - "$root" "$subnet" <<'PY'
import json
import pathlib
import shutil
import sys
root, subnet = pathlib.Path(sys.argv[1]), sys.argv[2]
keys = sorted((root/'generated/keys').iterdir())
assert len(keys) == 4
(root/'validators.json').write_text(json.dumps([key.name for key in keys]))
for node_number in range(1, 6):
    data = root/f'node-{node_number}'
    data.mkdir(mode=0o700)
    if node_number < 5:
        shutil.copy2(keys[node_number-1]/'key', data/'key')
    peers = []
    for i, candidate in enumerate(keys, 1):
        if i == node_number: continue
        public = (candidate/'key.pub').read_text().strip().removeprefix('0x')
        peers.append(f'enode://{public}@{subnet}.{10+i}:30303')
    (data/'static-nodes.json').write_text(json.dumps(peers))
PY

for node in 1 2 3 4 5; do
  modules=ETH,NET,WEB3,QBFT
  if [[ $node == 5 ]]; then modules=ETH,NET,WEB3; fi
  "${docker[@]}" run -d --restart unless-stopped --name "$network-$node" --network "$network"     --ip "$subnet.$((10 + node))" --user "$(id -u):$(id -g)" --memory 1550m --cpus 1.25     -e JAVA_OPTS=-Xmx850m     -v "$root/node-$node:/data" -v "$root/generated/genesis.json:/genesis.json:ro"     -p "127.0.0.1:$((19644 + node)):8545" "$image"     --data-path=/data --genesis-file=/genesis.json --p2p-host="$subnet.$((10 + node))"     --nat-method=NONE --discovery-enabled=false --rpc-http-enabled --rpc-http-host=0.0.0.0     --rpc-http-api="$modules" --host-allowlist=localhost,127.0.0.1     --rpc-http-max-batch-size=40 --rpc-http-max-request-content-length=1048576 >/dev/null
done
printf 'KasturiChain 108108 started with four validator processes and observer on localhost:19649.\n'
