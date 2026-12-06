# Mantra · मन्त्र · A Sanskrit contract engine for KasturiChain

Mantra (मन्त्र) is a deterministic execution engine, a native wallet format, and a rehearsal of a certified continuation from an existing EVM chain. A native account uses its own address, nonce and two signing keys. A native contract has its own inspected syntax and execution rules. Its runtime is implemented in Node.js and the contract source is written in the Devanagari dialect specified below.

## Run the digital rehearsal

```sh
npm ci
npm run mantra -- compile --source examples/निधिः.मन्त्र
npm run mantra:demo
npm run mantra:besu
```

The first demo uses the in-process Hardhat lab. The second starts four isolated Besu 26.11.1 validators using Docker. It creates an old EVM payment and vault, locks 10 lab NILA, replays the ordered native commands, closes the lab inbox at a finalized block, verifies the same state on the four nodes, then executes two certified native blocks. The first native block references the actual last legacy block hash. The lab leaves the old chain running to verify archival and application continuity. Besu has no execution role in the two native blocks.

The Besu demo prints paths under `lab/work/` for the report, native journal and public test policy. The journal can be verified offline.

```sh
npm run mantra:native -- verify --journal "$LAB_JOURNAL" --policy "$LAB_POLICY"
```

## Run a durable single-operator lab

Use Node.js 24 with ML-DSA and SQLite support. The bootstrap command verifies the existing quorum journal against its trusted public policy, then creates a new lab network at the archived EVM handoff. The original EVM block hash and anchored balances are reused. The earlier quorum journal remains separately verifiable under its own policy. The bootstrap refuses production chain IDs and requires a new output directory.

```sh
npm run mantra:single-lab -- \
  --archive out/sutra-native-journal.json --archive-policy out/sutra-demo-policy.json \
  --out ./out/mantra-local
```

Start the producer and observer in separate terminals. Each has a separate database. Both need the same bootstrap journal and pinned policy. Only the producer needs the private key and passphrase.

```sh
stage=./out/mantra-local
npm run mantra:node -- produce --journal "$stage/bootstrap/journal.json" \
  --policy "$stage/bootstrap/policy.json" --database "$stage/producer/ledger.sqlite" \
  --key "$stage/operator/key.json" --passphrase-file "$stage/operator/key.pass" --port 9041
```

```sh
stage=./out/mantra-local
npm run mantra:node -- observe --journal "$stage/bootstrap/journal.json" \
  --policy "$stage/bootstrap/policy.json" --database "$stage/observer/ledger.sqlite" \
  --peer http://127.0.0.1:9041 --port 9042
```

```sh
curl --fail-with-body -H 'Content-Type: application/octet-stream' \
  --data-binary @out/mantra-local/demo/deploy.tx http://127.0.0.1:9041/v1/transactions
curl --fail-with-body http://127.0.0.1:9042/v1/status
```

Both APIs bind to loopback. The observer pulls batches of certified blocks, verifies both signatures, and independently replays their transactions. The producer stores queued transactions and commits blocks and receipts atomically. An existing database is reopened against the pinned activation and replayed from the journal. For a consistent filesystem backup, stop the matching service and copy its entire database directory. Secure a separate backup of its bootstrap and any signing materials needed to recover the producer. Restore one active producer. Two independent producers with the same key can sign conflicting blocks. A producer outage stops new blocks until it recovers. Add `--empty` to emit blocks at the configured interval even when the queue is empty.

## From Pāṇini's structure to executable rules

The dialect uses formal categories inspired by the Aṣṭādhyāyī. A `संज्ञा` introduces a typed state name. `परिभाषा` is inherited by every entry. An `अधिकारः` scopes a rule and its parameters. `निषेधः` forbids an effect when its condition holds. `नियमः` is a state invariant checked at deployment and after every call, including staged balance changes. These are defined language semantics. The linguistic reference is the structure and organizing principles of the sūtras. [Aṣṭādhyāyī, IGNCA](https://ignca.gov.in/eBooks/Ashtadhyayi_Panini_SCV_Vol_01.pdf)

```text
संविदा निधिः ।
संज्ञा सञ्चयः पूर्णाङ्कः = ० ।
नियमः सञ्चयः = शेषम् ।

अधिकारः निक्षेपः () {
  निषेधः निवेशः = ० ।
  स्थापय सञ्चयः = सञ्चयः + निवेशः ।
}
```

The [full vault](../examples/निधिः.मन्त्र) also defines owner-authorized withdrawals. Contract source uses Unicode NFC, Devanagari words and digits, the danda, explicit punctuation and arithmetic symbols. Latin identifiers, invisible joiners, mixed-script tokens and fractional values are refused. Protocol envelopes carry decimals as strings and hashes as hexadecimal. Those wire representations are distinct from contract source syntax.

| Construct | Meaning |
|---|---|
| `पूर्णाङ्कः` | Checked unsigned integer, 0 through 2²⁵⁶ − 1 |
| `पात्रम्` | Native wallet address |
| `सत्यता` | Boolean |
| `कर्तृ`, `स्वामी`, `निवेशः` | Verified caller, immutable deployer and signed attached value |
| `शेषम्` | Actual staged contract balance, available to invariants |
| `आवश्यकम्`, `निषेधः` | Require and forbid |
| `स्थापय`, `प्रेषय` | Write declared state and transfer from the contract's balance |

Programs have a fixed 4,096-byte source limit, typed expressions and bounded numbers of state names, entries, arguments and operations. There are no programmable loops, recursion, dynamic code evaluation, host calls, general network or filesystem capability, cross-contract callbacks, wall-clock reads or floating-point math. Signed transfers, attached amounts, assignments and contract sends are staged and commit together after all guards and invariants pass. A correctly authenticated command consumes its nonce even if a contract rule rejects the effects. Malformed or unauthenticated commands leave wallet state untouched.

## Native wallets and certified blocks

Native addresses start with `निल१` and commit to the Ed25519 and ML-DSA-65 public keys. Contract addresses start with `सूत्र१`. Both signatures must verify over the same domain-separated command, including the network identifier, nonce, last valid height, sender and amount or contract procedure. Signatures from the old ordered phase cannot be replayed into the native phase. Wallet secrets use an AES-256-GCM keystore with scrypt and an owner-only passphrase file. A compromised device can expose both keys, so production custody needs separately protected keys and recovery.

Create a native wallet using Node.js 24 with ML-DSA support and a private passphrase file. The command prints only the address and public keys.

```sh
umask 077
openssl rand -hex 32 > wallet.pass
npm run mantra -- wallet --key wallet.json --passphrase-file wallet.pass
```

In the quorum rehearsal, three distinct approvals from a trusted four-member hybrid policy certify the handoff and every native block. The single-operator lab certifies both with one approval. Each approval supplies both signatures. Block headers bind the height, parent hash, native state, transaction commitment and receipt commitment. Importers verify the certificate and recompute all state effects. The offline signer reserves its vote on disk before signing and refuses to sign a second subject for the same chain, phase and height from that vote directory.

The offline command groups are as follows.

| Command | Scope |
|---|---|
| `mantra provision / lock / relay / close / sync` | Isolated EVM ordering and custody, using an unrelated relay and a fixed historical checkpoint |
| `mantra sign` with `--config` or `--journal --policy` | Native wallet signatures for the appropriate phase |
| `mantra:native policy / plan / approve / launch` | Configure trusted public keys and certify the finalized handoff |
| `mantra:native propose / approve / append / verify` | Produce, certify and independently replay native blocks |

Production needs authenticated validator networking, round changes, quorum recovery, dynamic membership, shared durable signing controls, and state-sync proofs. Hybrid authentication uses NIST-standardized post-quantum signatures. The language restricts contract capabilities, and the keys provide cryptographic authentication. [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) · [Besu QBFT](https://docs.besu-eth.org/private-networks/how-to/configure/consensus/qbft)

## Rehearsal evidence

On December 5, 2026, four Besu validators agreed on the same anchored state and preserved the original genesis, a historical payment and an existing EVM vault. The lab closed its inbox at height 14. The first native block at height 15 referenced the legacy block-14 hash. The native journal reached height 16 with the same 10 NILA of backing and independently verified hybrid certificates. The legacy lab could still finalize a separate ordinary transaction. The operator CLI rejected a conflicting vote for the same native height.

[Four-validator report](../out/sutra-besu-result.json) · [Verified native state](../out/sutra-native-verified.json) · [CLI verification](../out/sutra-cli-smoke.log) · [Full test log](../out/mantra-test-all.log)

The separate single-operator staging instance adopted the same lab block-14 anchor. It deployed a native contract at height 15, kept its receipt across a producer restart and deployed a second contract at height 16. The observer matched the producer's final block hash and state root and independently reproduced every opening balance. The status interfaces on the staging server listen locally on ports 19041 and 19042. [Staging verification](../out/mantra-staging-verification.json)

## How the handoff preserves history

```mermaid
flowchart LR
    A["Existing Besu blocks and EVM state"] --> B["Certified legacy checkpoint H"]
    R["Native wallet envelopes"] --> C["Lab inbox ordered by Besu"]
    C --> B
    C --> D["Independent Mantra replay"]
    D --> B
    B --> E["First native block H+1"]
    W["Ed25519 + ML-DSA-65 wallet signatures"] --> E
    E --> F["Native block journal"]
    B --> G["Historical EVM archive"]
```

1. **Parallel qualification.** Keep the current EVM client and archive. Inventory native balances, staking positions, accrued mining claims, tokens, NFTs and EVM contract state. Run independent Mantra nodes against known finalized checkpoints. Verify receipt completeness and inclusion against authenticated headers and reconcile the entire custody ledger before a real cutover.
2. **One custody decision per asset.** The lab debits legacy funds by fully locking them and credits exactly the confirmed amount on the native ledger. It checks total backing against the EVM balance. A production migration needs audited custody and recovery, an exit or explicit owner-approved retirement policy, and verifiable ownership bindings to new keys. Existing EVM bytecode and arbitrary storage need contract-by-contract migration. Existing contracts can be preserved using historical execution and, if needed, a versioned legacy lane.
3. **Agree on one boundary.** Pin the original block-0 hash, the exact last legacy block hash and height `H`, the reconciled anchored native state root and its hybrid validator policy. Preserve NILA issuance limits, prior usage of the cap, unsettled balances and claim rights. Finish the old write path and certify the boundary. The native parent is the already-finalized legacy block and the first native height is `H+1`.
4. **Coordinate consensus and archive.** Teach every production client to verify the historical header and execution format for heights through `H` and the native format for later heights. Agreement, transaction dissemination, data availability, snapshot import, and API history routing need production implementations and multiple independently operated validator rehearsals. Keep legacy block and contract history accessible. A validated abort before finalization can preserve the old route. After a new block finalizes, recovery must preserve that history.
5. **Verify before letting real funds cross.** Obtain independent reviews of wallet and validator cryptography, both transition rules, asset conservation, authorization and recovery. Exercise corrupted snapshots, omitted receipts, old-signature replay, the failover path and multi-node chain replays.

The current inbox accepts only lab chain IDs 31337 and 271828. Its locks are permanent inside the disposable test chain. Replay reads RPC receipts and checks the genesis and historical block binding, the deployed inbox code hash, custody totals and, in the QBFT lab, the requisite legacy commit seals. Complete EVM receipt-trie proofs and production native consensus are open work. No live node, current Proof of Ṛta contract, production asset or historical record was changed by this project.

The previous Sūtra name remains in signed protocol domains and address prefixes for compatibility with previously produced artifacts. The project and current commands use Mantra.
