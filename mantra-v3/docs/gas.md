# Gas cost and Polygon PoS comparison

## Measured behavior

On December 5, 2026 the public KasturiChain RPC quoted 1,000 wei per gas and reported a zero base fee. A plain transfer to an externally owned account uses 21,000 gas. The fee at that quote is 0.000000000021 NILA. Unit prices and denominating assets differ across networks. Compare actual gas used and the fee in each network's native asset.

The candidate optimizes sequential Keccak loop overhead and reuses memory for Merkle validation. It checks all four original chunks and ordered proofs, the exact sequential result and the v3 nonce target. The proof ABI and corpus root are compatible with the active engine.

| v3 proof, depth 10 | Active v3 code benchmark | Candidate gas used | Reduction | Candidate fee at 1,000 wei/gas |
|---|---:|---:|---:|---:|
| 2,048 rounds | 481,896 | 382,912 | 20.54% | 0.000000000382912 NILA |
| 8,192 rounds | 1,029,811 | 688,693 | 33.12% | 0.000000000688693 NILA |

Measurements are isolated EVM receipts using the same prepared 1,024-chunk corpus and deployed-v3 reference bytecode, with valid workload and depth in both runs. Calldata byte values can cause small gas differences. The candidate is local. The active engine's runtime is pinned by consensus. Replacing it requires a future state-preserving migration that keeps prior issuance, pending credits and bonds.

Run the local benchmark against a prepared corpus directory.

```sh
RTA_GAS_CORPUS=out/akshara-narada npm run bench:gas
```

Optional `RTA_GAS_REFERENCE_BUILD` points to a trusted previous Hardhat build-info file for comparison. Treat build-info as executable input to the isolated benchmark.

## Fee model

Polygon's Gas Station provides safe, standard and fast priority-fee estimates from recent block data. A similar wallet experience on KasturiChain can expose gas estimates and actual receipts and, if traffic warrants it, suggest priority tips based on congestion. Keep `zeroBaseFee` to preserve the no-burn policy. Standard fees can remain priority tips. The miner now displays actual gas and NILA fee from receipts. [Polygon Gas Station](https://docs.polygon.technology/tools/gas/polygon-gas-station) · [EIP-1559 fee mechanics](https://eips.ethereum.org/EIPS/eip-1559)
