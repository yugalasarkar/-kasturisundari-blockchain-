#!/usr/bin/env bash
set -euo pipefail

directory="$(cd -- "$(dirname -- "$0")" && pwd)"
tag="${1:-kasturi-besu:26.11.1-rta-claim1}"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
revision=a243c656bc128ca65a733f9daaa0cd08151bc78c
files=(
  consensus/qbft/src/main/java/org/hyperledger/besu/consensus/qbft/QbftProtocolScheduleBuilder.java
  consensus/qbft/src/main/java/org/hyperledger/besu/consensus/qbft/QbftForksSchedulesFactory.java
  consensus/qbft/src/main/java/org/hyperledger/besu/consensus/qbft/MutableQbftConfigOptions.java
  config/src/main/java/org/hyperledger/besu/config/QbftFork.java
  config/src/main/java/org/hyperledger/besu/config/QbftConfigOptions.java
  ethereum/core/src/main/java/org/hyperledger/besu/ethereum/mainnet/ProtocolSpecAdapters.java
  ethereum/core/src/main/java/org/hyperledger/besu/ethereum/mainnet/ProtocolScheduleBuilder.java
  consensus/common/src/main/java/org/hyperledger/besu/consensus/common/bft/BaseBftProtocolScheduleBuilder.java
)
for path in "${files[@]}"; do
  mkdir -p -- "$scratch/$(dirname -- "$path")"
  curl -fsSL --retry 3 "https://raw.githubusercontent.com/besu-eth/besu/$revision/$path" -o "$scratch/$path"
  expected="$(awk -v name="${path##*/}" '$2 == name { print $1 }' "$directory/upstream.sha256")"
  printf '%s  %s\n' "$expected" "$scratch/$path" | sha256sum -c -
done
patch --batch --forward -d "$scratch" -p1 < "$directory/qbft-height-transitions.patch"
patch --batch --forward -d "$scratch" -p1 < "$directory/qbft-claim-issuance.patch"
cp "$directory/java/RtaClaimRewardProcessor.java" "$scratch/consensus/qbft/src/main/java/org/hyperledger/besu/consensus/qbft/"
sha="$(cat "$directory/qbft-height-transitions.patch" "$directory/qbft-claim-issuance.patch"   "$directory/java/RtaClaimRewardProcessor.java" | sha256sum | cut -d ' ' -f1)"
docker build -f "$directory/Dockerfile" --build-arg "PATCH_SHA=$sha" --tag "$tag" "$scratch"
docker image inspect --format '{{.Id}} {{index .Config.Labels "org.kasturi.qbft-rta.sha256"}}' "$tag"
