# Proof of Ṛta specification

```mermaid
flowchart LR
    B["Four patched Besu validators"] -->|"End-of-block credit for eligible claims"| E["NilaRtaMiningEngine"]
    V["KasturiValidatorContract"] -->|"getValidators() from parent state"| B
    P["Bonded applicants"] -->|"Readiness heartbeats"| V
    B -->|"Three signed rotation votes"| V
    R["AksharaCorpusRegistry"] -->|"Root and manifest for epoch"| E
    D["On-disk corpus and Merkle levels"] --> M["Miner"]
    M -->|"Bond, four chunk proofs, sequential hash result"| E
    M -->|"Claim after the window, then withdraw"| E
    E -->|"Bond returned after applicable lock"| M
    F["Optional founder vault"] -->|"Cliff and linear release"| T["Immutable beneficiary"]
```

## Native issuance

KasturiChain's genesis allocation is `999999999782330753659272` wei. The existing founder address and allocation remain exactly as configured. Vault deposits are separate voluntary transfers. The maximum reward budget is `20000000000000000000000000` wei across all budgeted blocks. Genesis allocation plus scheduled gross minting is `20999999999782330753659272` wei. This bound uses the observed genesis baseline and assumes consensus rules exclude other issuance.

All formulas use integers. `F` is the activation height. `Y = 7884000` blocks is the maximum count over a nominal 365 days at four seconds per block. `N = 500` emission years. Linear decay keeps the first year under 108,000 NILA and reaches the exact cap in a finite schedule.

```text
C = 20,000,000 × 10^18
D = Y × N × (N+1)/2
s = floor(C / D)
R = C mod D
q = floor(R / Y)
r = R mod Y

Year y ∈ [0,498] budgets (500-y) × s wei per block.
Year 499 uses s+q+1 for its first r blocks, then s+q.
Block F+500×Y and every subsequent block have zero new budget.
```

With the production parameters, the first rate is `10126879675453500` wei per block. The first-year maximum budget is `79840319361275394000000` wei, or about 79,840.32 NILA. The initial 108-block window budget is `1093703004948978000` wei. At active `F = 160000`, the final nonzero budget rates start at heights 3,934,276,000 and 3,936,996,000. The budget ends at height 3,942,160,000.

An active v3 window accepts proofs for its first 108 blocks. Each span's budget is the difference in the cumulative schedule evaluated at its start and the next start, clipped at the end of issuance. After each 50 distinct successful windows, the wait between starts increases by 75 blocks, up to a total spacing of 151,200 blocks. Idle periods can reduce actual issuance. The cumulative formula uses an arithmetic progression and has constant evaluation cost.

## Issuance only on an eligible claim

- The QBFT transition selects the validator contract and pins the mining engine address and exact deployed code hash. Unconditional block reward stays zero. Transaction fees follow ordinary QBFT routing.
- After a window ends, a miner with a valid proof can call `claim(epoch)` once. Its weight is `floor(sqrt(min(bondWei, 10000×10^18)))` and its payable share is `floor(budget × weight / totalWeight)`. The claim deadline is eight windows after the earning window ends.
- The contract records the claim and increases `mintRequested`. On proposal and import, the Besu reward processor checks the pinned code hash and the two cumulative counters, applies only the positive difference `mintRequested − mintFulfilled` to the engine balance, and advances `mintFulfilled`. Once the block finalizes, the miner can withdraw that credit to a recipient of their choice.
- A zero-proof window, an expired unclaimed share and rounding dust all leave the corresponding budget unissued. The budget is a ceiling. There is no automatic catch-up of unused windows or rounding remainders.
- At a finalized block, `minedPaid ≤ mintFulfilled = mintRequested ≤ C`. The contract checks a per-miner issuance checkpoint before allowing withdrawal, and it protects other users' posted bonds. Unconditional block issuance remains zero even when proofs exist.
- The mechanism runs in Besu core. All validators and block-importing nodes need the same release and configuration before activation. An audited image and coordinated rollout are required for live use.

## Mining proof

**Kāla.** The seed binds the domain, chain ID, engine address, epoch, miner address, the parent of the epoch's first block, corpus root, round count and current PoW target. The verifier recomputes exactly `h[i+1] = Keccak256(h[i])`, with rounds `min(8192, 2048 + 128×previousEpochValidParticipants)`. It also checks that `Keccak256(abi.encode(seed, result, nonce))` is at most the current target. The target starts at `uint256.max >> 12`, decays by a factor of 0.9 at each escalation tier and is floored at `uint256.max >> 42`. The hash chain has sequential dependencies. The nonce search can run in parallel and later tiers can raise computational and energy demands substantially. Sub-15 W operation needs a measured device benchmark across the intended difficulty range.

**Akṣara.** A corpus is a byte stream cut into 1,024-byte chunks, padded with zero bytes to a permitted power of two from 8 through 2²⁴ chunks. Every leaf is `Keccak256(0x00 ‖ uint32BE(index) ‖ Keccak256(chunk))`. Parent nodes are `Keccak256(0x01 ‖ left ‖ right)`. Derive index start from `Keccak256(abi.encode(seed,0)) & (chunks-1)`, and the stride from `(Keccak256(abi.encode(seed,1)) & (chunks-1)) | 1`. Check the full bytes and ordered siblings at `(start + i×stride) & (chunks-1)` for `i=0..3`. The odd stride makes the four indices distinct. The manifest binds the original SHA-256 and exact source length, the chunk parameters and the root. The registry owner can append future roots with at least two windows of notice. Sampling proves access to the challenged bytes. It can be serviced by remote storage, so it provides no proof of physical locality or continuous custody. Block proposers influence the anchor and can censor submission.

**Satya.** Mining requires a 100 NILA bond eligible in the next full window, or the first window for deposits before the fork. Only one accepted proof per address and window is paid. An in-window submission of a cryptographically wrong proof blocks further submissions from that bond and locks it until eight more windows pass. The owner can then withdraw the full principal. Wrong epochs, missing bonds and duplicates revert without penalty. Exit disables submission immediately and delays withdrawal. The square-root cap reduces the marginal weight of a single funded address. Multiple independently bonded identities can split stake. Preventing Sybil splitting requires a verifiable identity or scarce resource beyond a per-address cap.

## Validator rotation

The four historical validator addresses seed the roster. Release preparation requires four 1,000 NILA bonds. A candidate applies by bonding and posting three consecutive 108-block-period heartbeats. Three distinct, bonded current validators sign the same EIP-712 ballot, including the outgoing and incoming addresses and roster version. Any account can queue valid signatures and activate a ready candidate after 216 blocks. Activation changes one seat and keeps the set at four. Heartbeats show transaction reachability. Incumbents independently check that the candidate's Besu node is in sync and peered with the other validators.

Conflicting signed roster ballots or two different same-height, same-round Besu commit seals suspend rotation voting and lock the validator's bond for the evidence period. Native evidence uses the original round-specific header preimages with empty commit lists and verifies their common parent against `BLOCKHASH`. Submit it within the 256-block parent history window. Evidence collectors must retain two signed messages and the matching headers. Canonical RPC history alone exposes only the canonical side. The suspension leaves the address in the QBFT set until a quorum authorizes replacement. The owner can recover the full bond after leaving the set and clearing the locks. This avoids silently reducing the live quorum. Ballot evidence is accepted for seven nominal days, and withdrawals wait through the ballot evidence horizon. This is permissionless application with accountable, quorum-gated activation.

## Independent review scope

Tests and internal source review cover emission integration, liabilities, proof-domain separation, positional Merkle verification, exit/claim boundaries, both validator penalty paths and the observed client scheduling regression. Independent audit, long-term power measurement, concurrent operator rehearsals and off-canonical evidence collection remain separate release work. Review the image, chain assumptions, corpus quality and shared-host failure domain alongside the contracts.

- [Besu QBFT transitions](https://docs.besu-eth.org/private-networks/how-to/configure/consensus/qbft#transitions)
- [Pinned Besu spec selection](https://github.com/besu-eth/besu/blob/26.11.1/ethereum/core/src/main/java/org/hyperledger/besu/ethereum/mainnet/ProtocolScheduleBuilder.java)
- [Pinned native seal hashing](https://github.com/besu-eth/besu/blob/26.11.1/consensus/common/src/main/java/org/hyperledger/besu/consensus/common/bft/BftBlockHashing.java)
