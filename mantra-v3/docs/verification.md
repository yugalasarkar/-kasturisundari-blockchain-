# Verification

## December 5, 2026 gas and hybrid revision

Thirteen Hardhat cases passed. The optimized verifier retained the v3 nonce-target check, Merkle format and exact hash-chain rule. The hybrid signature tests rejected missing signatures, a different signer, tampered bytes and replay across artifact scopes or chains.

Slither reported 15 medium, three low and two informational findings, with zero high-severity findings. Review covered intentional integer truncation, equality guards, default-initialized locals and the two assembly hashing blocks. This was an internal check.

An isolated four-validator Besu rehearsal accepted a proof built from a hybrid-attested corpus. It observed an idle window with zero issuance and completed a subsequent claim and withdrawal with matching mint counters on all validators. It preserved the historical balance, contract and block-0 hash. The genesis tool verified both signatures on a copy of the active configuration using temporary test keys and confirmed that block 0 matched the original. No production trust keys or configurations were changed.

The read-only production preflight matched the activated v3 runtime hash and the issuance counters. The optimized bytecode remains a candidate. See the [gas measurements](gas.md) and [security review](security.md).

Raw evidence is available in the [four-node result](../out/integration-gas-hybrid.json), [Hardhat log](../out/test-gas-hybrid-final.log) and [signed genesis verification](../out/hybrid-genesis-verification.log).

## November 28, 2026 claim-only release

## Live read-only survey

Public RPC and the four validator RPCs plus the server observer reported Besu 26.11.1 and the production genesis hash `0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985`. All five server endpoints returned the same hash and state root at height 149,878. The four observed validator addresses match the intended set. The native balance of each validator address is below the proposed 1,000 NILA bond. Production services, files and balances were left in place.

## Claim-only issuance revision

The revised contracts remove idle-window currency transfers and all bond forfeiture. Miner proof penalties temporarily suspend eligibility and lock the principal. Validator evidence temporarily suspends voting and extends the bond lock. The NILA reward budget and the 20 million NILA ceiling are unchanged.

Eleven Hardhat cases passed, including 100 deterministic fuzz inputs, the exact budget cap, rejection of forged proofs, two validator penalty paths, vesting, and a per-miner issuance checkpoint. The unit tests verify zero issuance for idle and expired shares, return of the full frozen bond, and withdrawal of one funded credit while another miner's claim remains outstanding.

The local Solidity static analysis reported 12 medium, three low and one informational result, with no high-severity finding. The results include expected integer truncation, hash and counter comparisons, timestamp-based vesting and zero-initialized locals. This was an internal review.

The Besu image includes the block-height scheduling correction and a claim-only reward processor. The configuration verifier checks this image's patch digest and the engine's address and code hash fields in the transition. An isolated mainnet-genesis comparison returned the same complete block-0 header for the original and the candidate, with one future transition. The candidate contains lab contract addresses. Production generation verifies the real deployment receipts.

The four-node Besu rehearsal rolled the client and configuration while retaining the pre-fork history, contract and user balance. It finalized a complete idle window with zero issued wei and no change at the dead address. After accepting a proof in the following window, it issued only the amount actually claimed. The miner withdrew that exact amount and all four validators agreed on the cumulative issuance. The lab accelerates the budget decay with 108-block years. Production uses 7,884,000-block years.

Raw evidence is preserved in the [four-node result](../out/integration-no-burn.json), [Hardhat log](../out/test-no-burn.log), [stock regression log](../out/stock-regression-no-burn.log) and [block-0 verification](../out/genesis-no-burn.log).

This November review preceded the production activation. A future engine migration still requires independent review.
