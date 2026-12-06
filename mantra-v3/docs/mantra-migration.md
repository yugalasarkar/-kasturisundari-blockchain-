# KasturiChain migration rehearsal

The rehearsal uses a read-only snapshot of chain `108108` at block `281402`. Its QBFT checkpoint has three distinct signatures from the pinned four-member roster. The first production Mantra block is specified as `H+1`, with the hash of the final Besu block as its parent. A new checkpoint must be captured and reconciled at the actual cutover height.

| Rehearsal evidence | Result |
| --- | --- |
| Legacy history | `281,403` verified blocks including genesis, `51` transactions and `50` logs |
| NILA | Eight positive accounts, with MPT proofs that sum to genesis plus fulfilled issuance at the checkpoint |
| Proof of Ṛta | `100 NILA` in the mining bond and no pending reward from the active engine at this checkpoint |
| Validator escrow | Four bonds of `1,000 NILA` each |
| Satya | `23` records, `12` NFTs, and `12` books recovered byte-for-byte from the release files |
| Full book data | `165,822,107` UTF-8 bytes in `23,140` chunks. The Mahābhārata source is `69,966,568` bytes |

The archive verifies header hashes, parent links and the transaction and receipt tries from genesis through the signed checkpoint. It stores signed transaction bytes and complete receipts. The offline verifier recomputes those commitments. It verifies the terminal QBFT certificate and does not re-execute historic EVM state transitions. Historic contract inspection still requires a replay-capable Besu environment or verified state exports. The active chain's EVM runtime bytecode found by the inventory was saved and checked against account proofs. Six additional deployments require a disposition review, including three with nonempty storage and one earlier mining-engine deployment.

The read-only inventory combines EIP-1186 proofs with contract reads confirmed across two of the operator's Besu nodes. Its positive-balance sum equals the upper bound from the genesis allocation and the active mining engine's proven issuance slots. Deployments with zero balance can still hold application rights. The supply check therefore accompanies the contract and storage inventory. [EIP-1186](https://eips.ethereum.org/EIPS/eip-1186)

The server quorum rehearsal ran four separate validator processes on one host. The opening block finalized in round 1 with the original proposer absent. All four members later agreed on the same native root. Production stopped in the lab at block 64 with two members offline and resumed at block 65 after one returned. The probe negotiated `TLSv1.3` with `X25519MLKEM768`, rejected a client without a trusted certificate, and retrieved the full Mahābhārata over that connection. The validator containers were stopped after the drill and their data was retained. [Quorum evidence](../out/mantra-quorum-stage-verified.json) · [Complete book verification](../out/mantra-shastra-stage-verified.json) · [Archive verification](../out/mantra-mainnet-archive-verified.json) · [Historical mining proof replay](../out/mantra-rta-proof-replay.json)

## Four conditions for production activation

1. **Consensus and data availability.** Use four validator identities with independent keys, mutual TLS, hybrid key exchange and hybrid block approvals. The lab tested a rotating proposer, votes scoped to height and round, durable locks and votes, and three-member certificates. It exercised a missing proposer, loss of quorum, and restart and catch-up. Production still requires independently operated validator hosts, a security review, and partition and restore trials using the production topology.
2. **Rights and wallet binding.** Repeat the account, contract and escrow reconciliation at the actual `H`. An EOA binding requires the old wallet to sign EIP-712 and the new wallet to sign the same intent with Ed25519 and ML-DSA-65. It binds the exact checkpoint, allocation and native network. The preparation tool changes no balance. Complete the binding ceremony by the published cutoff height, retain an explicit recovery path for unbound rights, and decide separately how contract-wallet ownership is verified. Finish consensus integration of Proof of Ṛta mining and settlement and compare it to the active engine, including pending proofs, escrow, claims and the remaining issuance cap. [EIP-712](https://eips.ethereum.org/EIPS/eip-712) · [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271)
3. **Opening Satya state.** Every validator verifies the exact prior book bytes against the Satya hashes and the approved SHA3-256 roots before the first native block. The v2 lab seeded the `23` real catalog records and all `12` books at its first native block. The node replays its verified import before signing and serves the book parts from its own SQLite database. `/mantra` is a Satya preview route; public publishing, checkout, explorer and API traffic require coordinated application cutover. Account and NFT ownership, marketplace rights, invoice history and the archive require the same final checkpoint.
4. **Versioned upgrades.** Legacy `v1` snapshots and roots retain their historical format. `v2` carries `version`, `core` and `sections`, with separate catalog and edition sections. The activation certificate binds the switch height and its imported state. The runtime verifies the section schema for the selected version. New sections can be introduced in a new supported version at an agreed height. Production needs a governance decision and a replay rehearsal for each future transition.

The lab-only `PaniniInboxLab` escrow and its chain checks remain in place. The production snapshot workflow is read-only and runs outside that contract. The large legacy archive uses a paged SQLite store. The `v1` journal and per-block limits remain protocol compatibility rules. New limits require a common execution-version and validator rollout.

## Reproduce the read-only workflow

Use loopback RPC endpoints or SSH tunnels to a read replica and a QBFT-enabled corroborating endpoint. `--index` takes a JSON export with `genesis`, `height`, and `transactions` pairs of `[blockHeight, transactionHash]` from the existing index. The index locates candidate transactions. The archive download across all blocks checks completeness independently. The plan and seed operations work offline.

```sh
npm run mantra:archive -- download --file out/legacy.sqlite --rpc "$LEGACY_RPC" --peer "$QBFT_RPC" --height "$H"
npm run mantra:archive -- verify --file out/legacy.sqlite
npm run mantra:inventory -- --rpc "$LEGACY_RPC" --peer "$QBFT_RPC" --height "$H" \
  --index "$INDEX_EXPORT" --satya ../satya-kasturi/public/network.json --checkout "$CHECKOUT_CONTRACT" \
  --out out/live-inventory.json
npm run mantra:plan -- --inventory out/live-inventory.json --out out/opening-plan.json
npm run mantra:books -- --plan out/opening-plan.json --sources ../satya-kasturi/public/editions --out out/book-seed
npm run mantra:gateway -- --plan out/opening-plan.json --archive out/legacy.sqlite
```

`mantra:bind` produces the EIP-712 message, creates the corresponding hybrid approval, or verifies a bundle against the fixed plan and destination network. Use `message`, `approve`, and `verify` respectively. Keep legacy private keys in their wallet software. Never populate a production bundle with test signatures.

## Run the four-validator lab

```sh
npm run mantra:quorum-lab -- --archive out/sutra-native-journal.json \
  --archive-policy out/sutra-demo-policy.json --satya-seed out/book-seed --out out/quorum-lab
```

Each member starts with `mantra:node -- validate`, a distinct encrypted keystore, its own `--database`, the common signed `--journal` and `--policy`, and the independently checked `--edition-seed`. Specify exactly three `--neighbor` URLs. Local HTTP is restricted to loopback. For connections between hosts use `--tls-cert`, `--tls-key`, `--tls-ca`, and the explicitly selected private `--bind` address. Provision a dedicated CA and certificates with the corresponding IP or DNS SANs. The TLS policy requires mutual TLS 1.3, limits the offered key-exchange group to `X25519MLKEM768`, and authenticates consensus messages using the pinned hybrid validator keys.

New editions use signed `edition-open`, `edition-chunk`, and `edition-seal` operations after the certified v2 height. A chunk is at most 7 KiB so its base64 body and signatures fit in the existing 18,000-byte envelope. Chunks are individually checked as UTF-8, ordered and folded into the SHA3-256 text commitment. On-chain imports seed authenticated bytes on each member at the opening boundary. For regular publications, signed block records contain the text bytes and each node indexes them atomically in SQLite. Read metadata or the complete sealed edition at `/v1/editions/{id}` and `/v1/editions/{id}/text`. Query `/v1/satya/records` for imported registry entries and their native edition IDs.

For the Satya preview, set `SATYA_MANTRA_PREVIEW_UPSTREAM` to the loopback URL of the Mantra observer and `SATYA_MANTRA_HISTORY_UPSTREAM` to the loopback URL of the legacy archive gateway. Run `npm run dev` in the Satya checkout and browse `/mantra`. Production hosts should route the preview API to a read replica, with no validator keys in the site service.

## Protocol v3 mainnet cutover, native Proof of Ṛta, and post-quantum claim cutoff

Protocol `v3` (`Mantra/state/v3`) adds direct `108108` cutover activation (`mainnetCutover`) without going through `PaniniInboxLab`, native Proof of Ṛta consensus accounting, on-chain legacy EOA claims with an enforced post-quantum cutoff height, and native Satya publishing + NFT ownership:

- **All legacy deployments classified (`unresolved: []`):** `0xaf1b32e1e878615638e7cf2e46ad7fa3ca1e9381` was identified as `KasturiSandeshMesh` (`balanceWei = 0`, empty storage trie root `0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421`) and marked safe for retirement alongside the empty DEX and unused earlier mining deployments.
- **Direct `108108` cutover (`npm run mantra:cutover`):** Generates a 3-of-4 BFT `v3` activation journal anchored directly at Besu mainnet height `H` (`281402` in rehearsal -> first native block `281403` with parent `0xa321a20d...`), preserving total NILA supply, all 23 Satya records, 12 NFTs, and all 12 full-text editions (`165,822,107` UTF-8 bytes) with exact balance+escrow reconciliation.
- **Native Proof of Ṛta (`panini/rta-native.cjs`):** Supports `rta-bond`, `rta-unbond`, `rta-submit`, `rta-claim`, and `rta-corpus` directly inside Mantra consensus using the exact 500-year `20M NILA` schedule, 4-chunk Akṣara Merkle sampling, sequential work rounds, and tier escalation (`+75` blocks every 50 successful epochs). Read live state via `GET /v1/rta`.
- **On-chain `legacy-claim` with post-quantum expiry (`panini/legacy-cutover.cjs`):** Unbound legacy `0x...` EOAs retain their proven balance, bonds, NFTs, and roles in `legacyPending` and can claim on-chain with EIP-712 + `Ed25519 + ML-DSA-65` up to `claimCutoffHeight`; after that block, `secp256k1` claims fail permanently (`LEGACY_CLAIM_EXPIRED`). Read pending claims via `GET /v1/legacy-pending`.
- **Native Satya publishing & NFTs:** Supports `satya-publish` (sealing a native edition into `satyaRecords` and optionally minting an NFT) and `nft-transfer`. Read NFTs via `GET /v1/nfts`.

```sh
npm run mantra:cutover -- --plan out/mantra-mainnet-opening-plan.json \
  --inventory out/mantra-mainnet-inventory-verified.json \
  --satya-seed out/mantra-shastra-seed --out out/mantra-v3-rehearsal
```
