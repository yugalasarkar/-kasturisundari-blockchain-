# KasturiChain deployment runbook

Proof of Ṛta v3 is active on mainnet from block 160,000. The original initial-activation procedure below is retained for reference and isolated networks. Never replace the active history by generating a fresh initial transition. A reviewed migration must keep the live history and native issuance, so the production deploy and prepare commands reject a repeat initial activation. See the [live security review](security.md).

## Network and client

The read-only survey on 2026-11-28 found four live validator containers `kasturi-qbft-free-1` through `kasturi-qbft-free-4` on the supplied server and observer `kasturi-qbft-free-5`. Validator RPC ports are 19745–19748 on the host loopback, with the observer on 19749. The current nodes share `/home/ubuntu/kasturi-qbft-free/generated/genesis.json` and have separate data directories. All five returned the same block-0 and historical checkpoint hashes and state roots. Mainnet operators use private validator endpoints behind SSH or equivalent private access. Before the original rollout, the four consensus wallets had less than 1,000 NILA each. Their funded bonds were verified in the production deployment manifest.

### Required client correction

Besu 26.11.1's schedule builder clones the execution milestone type onto QBFT transitions. With Prague, Cancun and Shanghai active at timestamp zero, a future QBFT block height can become a timestamp comparator. In the isolated reproduction a restarted validator rejected a pre-fork block because it expected contract-mode extra data. Reusing the stock image with the generated transition configuration risks a historical validation mismatch and quorum loss.

The provided patch marks positive BFT transitions as block-number milestones when all configured execution timestamps are zero. It preserves the execution schedule at genesis and rejects mixing this patch's future height transitions with positive execution timestamps. The supplied script also builds the claim-based issuance processor against the pinned 26.11.1 image and verifies the exact upstream source bytes before applying the two patches. Upstream 26.11.3 still contained the same milestone-inheritance path when checked. Adopt a later upstream fix only after repeating the reproduction and full rehearsal. [Pinned upstream scheduler](https://github.com/besu-eth/besu/blob/26.11.1/ethereum/core/src/main/java/org/hyperledger/besu/ethereum/mainnet/ProtocolScheduleBuilder.java)

## Prepare and verify

1. Capture the original genesis SHA-256 and full block-0 header, current head hash/state root, four current validator addresses, total genesis allocation and service/image inventory. Confirm three independently reachable healthy validators can finalize with one offline. Keep operator access to the fourth node and to the observer.
2. Build the corrective image with `./besu/build.sh`. Record its immutable image digest and patch SHA-256. Run `npm test`, `npm run lab -- --stock-regression`, and `npm run lab`. Review the client patch, contracts and traces independently. Test the production image using restorable copies of the current database and the exact deployment configuration before arming live.
3. Take an application-consistent backup of every separate database and the original Compose and genesis configuration. Back up validator keys via the established secret-management path. Rehearse restoration on an isolated network, with separate keys and no peers connected to production. Record a finalized historical transaction, archive block, account balance and bytecode for comparison.
4. Decide the actual future height, multisig governor and approved corpus. The proposed starting height is 250,000. Require at least 1,800 blocks of lead when generating the file, and provide enough maintenance margin to roll both rounds, verify and abort. Pin an agreed height shared by all operators before deploying the immutable contracts.

```sh
npm ci
npm run compile
mkdir -p out
npm run audit:read -- --rpc "$PUBLIC_RPC" --validator "$VALIDATOR_RPC_1" --validator "$VALIDATOR_RPC_2" --validator "$VALIDATOR_RPC_3" --validator "$VALIDATOR_RPC_4" --fork "$FORK_BLOCK"
npm run corpus -- --input "$APPROVED_CORPUS" --out out/akshara
```

Verify both signatures on the corpus manifest using the [release trust policy](security.md). Set `RTA_HYBRID_TRUST` before running the production CLI. The production deployer uses an encrypted Ethereum keystore at `RTA_KEYSTORE` and a separate protected `RTA_KEYSTORE_PASSWORD_FILE`. Use a controlled signing host and a private validator RPC that accepts zero-priced legacy transactions. Gate public ingress separately according to the existing RPC operator policy.

```sh
npm run upgrade:deploy -- --broadcast --rpc "$VALIDATOR_RPC_1" --fork "$FORK_BLOCK" --governor "$CORPUS_MULTISIG" --corpus out/akshara --out out/deployment.json
```

The four validator operators independently sign `bond()` payable transactions for at least 1,000 NILA to the deployed validator contract from their consensus addresses. Use their existing key custody, never export them to the deployment host. The corpus multisig accepts `transferOwnership` via `acceptOwnership()`. Release preparation verifies actual constructor calldata and bytecode, the bonded live roster, approved corpus root and governor.

```sh
npm run upgrade:prepare -- --rpc "$PUBLIC_RPC" --validator-rpc "$VALIDATOR_RPC_1" --manifest out/deployment.json --out out/genesis.json
# After both release signatures are present beside genesis.json:
npm run upgrade:verify -- --genesis out/genesis.json --image "$REVIEWED_LOCAL_IMAGE" --trust "$RTA_HYBRID_TRUST"
sha256sum out/genesis.json out/deployment.json
```

The generated `config.transitions.qbft` array has one entry. It keeps the regular block reward at zero and pins the deployed engine and its runtime code hash. Issuance ceilings and decay are enforced in the engine. All preexisting genesis values remain byte-for-byte equivalent as parsed JSON. Share the generated file's digest, construction manifest, client digest, release approvals and proposed fork details over the operator channel. The stock database history, keys and network settings are reused. A separately signed founder vault deployment can be performed anytime with its own transfer amount and Unix timestamps.

## Rolling cutover

The public fee-admission gateway on port 19761 uses observer 19749. For continuous public RPC, first sync an independent observer or designate a healthy private node as an interim upstream. Run the same fee-admission gateway on a separate loopback port pointed at that upstream, verify reads and the fee policy, then switch Nginx with a validated graceful reload before restarting observer 19749. Keep the alternate upstream healthy and on the same client and transition configuration if routing remains there at activation. Route back after the observer catches up. Public clients must continue to pass through fee admission.

1. Keep all nodes on the original genesis. Roll the audited patched image through one validator at a time. On the affected host, confirm whose service and mount each restart will affect. Keep at least three validators connected. The restarted validator must catch up, match a known finalized hash on a peer, report the same block-0 hash and roster, and demonstrate continuing finalization before moving to the next node. Roll the observer after validation. A one-node restart can trigger a QBFT round change and delay block production even when quorum holds.
2. Still well before `FORK_BLOCK`, atomically stage only the verified new genesis configuration. For the existing single-file bind mount, recreate each target service against the new path so it reads the new inode, retaining its existing volume, key, peers, network IP and local RPC binding. Roll validator by validator with the same checks. Keep the healthy observer available at the public RPC. Update and check the observer and every other independent block-importing client before the fork.
3. Compare the genesis file digest and client image digest on every node. Compare pre-fork account balances, history, code, common finalized hash and state roots on all endpoints. No funds should have entered the mining engine from QBFT yet. Pause on any validation error or unexpected funding.
4. Compare genesis hash, contract roster and finalized hashes at `FORK_BLOCK-1`, `FORK_BLOCK` and `FORK_BLOCK+1`. At the first idle window boundary confirm that `mintRequested`, `mintFulfilled` and the engine's balance show zero issuance. Verify a real proof, then check that only the claimed share was issued and that the miner can withdraw it.
5. Monitor block lag, signer counts, elapsed time since finalization, `mintRequested`, `mintFulfilled` and `minedPaid`. At a finalized block the two issuance counters must agree. Alert on any divergence or engine runtime code hash mismatch. Confirm consensus convergence on all validator and observer RPCs after a paid claim.

Before the fork, abort by restoring the original genesis on updated nodes one at a time, using the same healthy-quorum checks. The pre-fork deployed contracts can remain dormant. After finalization under new rules, operators must continue the matching client and schedule or coordinate a new future transition. Reinstalling an old genesis configuration after crossing the fork risks a divergent chain. Restoring a pre-fork database over a live node would discard finalized history.

## Mining client

```sh
npm run miner -- --rpc "$NODE_RPC" --engine "$ENGINE" --bond 100
npm run miner -- --rpc "$NODE_RPC" --engine "$ENGINE" --corpus out/akshara --recipient "$PAYOUT_ADDRESS" --trust "$RTA_HYBRID_TRUST"
```

Use an encrypted keystore for each worker and avoid sending other transactions concurrently from the same key. The miner uses its endpoint's `eth_gasPrice` by default, so community users can submit through the existing public gateway with ordinary network fees. `--gas-price-wei 0` is available when the private endpoint and operator policy permit it. The miner verifies its disk samples locally, simulates the proof on chain and checks its receipt for the acceptance event. It skips the last few blocks of a window to reduce late submissions. When a window closes it requests the proved share and withdraws it once the consensus mint is confirmed. Pass multiple `--corpus` options when staging a root change. Workers wait for transaction resolution before signing more. If an endpoint leaves one pending indefinitely, recover its receipt or replace that exact nonce through the operator's existing transaction process.

Validator rotation uses `heartbeat()` in consecutive periods and `queueRotation(vote, signatures)` with three distinct active signers sorted by numeric address. The domain and fields are in `KasturiValidatorContract.sol`. Keep the candidate peered and in sync, keep all four original nodes running and confirm the new roster after `activateRotation()` finalizes. For native equivocation, use the commit preimages from the signed evidence, reconstruct canonical preimages for ordinary RPC headers with `scripts/qbft-commit.cjs`, and submit `penalizeNativeCommit` within the recent-block hash window.
