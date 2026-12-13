# Mantra v5 release candidate

The production v4 recovery and the v5 protocol release have separate artifacts. The v4 rollout restores certified history, limits empty proposal frequency to the configured period, checks stored checkpoints before using them, and pauses validator writes before the filesystem reserve is exhausted. The public bridge probes each validator and can serve reads through a configured validator while the observer recovers.

## Release authorization

- Reconcile chain 108108 at the final Besu block. Verify the historical archive and its receipts, then compare its last block hash with the first native block's parent and check the final EVM state proofs against the certified opening allocation.
- Run `node scripts/mantra-v5-rehearsal.cjs CERTIFIED_V4_CHECKPOINT ARCHIVE_REPORT` using a production state copy. The script checks production signatures, creates disposable validator keys for a distinct network, executes the upgrade and compares all existing state sections.
- After independent review, agree on the native network, finalized anchor height and hash, target height, and the hashes from `node panini/cli.cjs release-hashes`. Write the manifest with fields `network`, `version`, `height`, `anchorHeight`, `anchorHash`, `engineSha256`, and `ephemerisSha256`. Heights and version are decimal strings.
- Each validator independently reviews and signs this exact local build and manifest with `node panini/cli.cjs release-approve --manifest MANIFEST --key KEYSTORE --passphrase-file PASSPHRASE_FILE --out APPROVAL`. Combine three distinct approvals in the release object `{ "manifest": { ... }, "certificate": [ ... ] }`. Apply the agreed file using `--upgrade-release` on every validator and observer before the activation height. Keep the same release file for archival replay. Neither environment settings nor an unsigned manifest determine the fork.
- Compare finalized hashes, roots, book availability and queue health across the four nodes. Confirm storage headroom and restore from an independently checked checkpoint in a staging drill. The database reserve protects against another SQLite write failure while waiting for sustained storage capacity.

## Language version 2

Contracts deployed before v5 retain language version 1. New contracts store their interpreter version. Language version 2 uses Devanagari identifiers and digits, and adds `नीलराशिः` for NILA in wei. Use `नीलराशिः(२५)` for 25 wei. Addition and subtraction require equal units. Multiplication by a plain integer preserves the asset unit. `प्रेषय` takes a typed NILA amount.

Declare a map with `संग्रहः नाम पात्रम् नीलराशिः १६ ।`. The value type may be `पूर्णाङ्कः`, `नीलराशिः` or `सत्यता`. Capacity is between 1 and 128. Absent values read as zero or false. Writing zero or false clears the entry. Use `नाम(पात्रम्)` for a lookup and `स्थापय नाम(पात्रम्) = राशि ।` for a write. `स्वाम्यधिकारः ।` requires the contract owner. `घोषय नाम(अभिव्यक्तिः) ।` records a typed value in the transaction receipt, with at most eight emissions per call. Effects commit together after the state invariants pass.

Calendar values come from a recorded anchor. Contracts may use them in entry logic and guards. The compiler limits invariants to contract-owned state and balance so a new calendar anchor cannot retroactively break a contract. The publisher registered in ledger state authorizes the global anchor. Verify future-date and operating procedures during independent review.

The workbench runs the same compiler as the node, accepts native text and offers a local simulator, typed examples, an advisory Devanagari identifier check based on Unicode UTS #39, and a user-initiated Dhana handoff. It checks the wallet's network version before requesting deployment approval.

## State and HDC

Version 5 updates persistent Merkle branches for balances and nonces. The cold snapshot remains complete and can be rebuilt independently. The compressed trie caps each proof path at 256 routing bits and supports proofs of presence or absence. Historical versions retain their existing state commitment rules.

`node scripts/mantra-load.cjs` measures hybrid consensus finalization, transfer envelope sizes, and verified Satya text retrieval in an isolated four-node loopback cluster. `node scripts/satya-hdc.cjs --catalog CAT --query QUERY` is a bounded Satya title-search prototype. It ranks 1024-bit vectors by similarity and returns the existing content hash and edition ID. Search stays outside consensus, and the edition's cryptographic proof still establishes its contents.
