// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {StorageSlot} from "@openzeppelin/contracts/utils/StorageSlot.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AksharaCorpusRegistry} from "./AksharaCorpusRegistry.sol";
import {EmissionSchedule} from "./EmissionSchedule.sol";

contract NilaRtaMiningEngine is ReentrancyGuard {
    using Address for address payable;

    error BadConfig();
    error Inactive();
    error WrongEpoch();
    error SeedUnavailable();
    error BondUnavailable();
    error AlreadySubmitted();
    error BadRecipient();
    error ClaimUnavailable();
    error RewardNotFunded();
    error SupplyCapExceeded();

    uint256 public constant EPOCH_BLOCKS = 108;
    uint256 public constant ESCALATION_INTERVAL = 50; // Every 50 successful mining epochs.
    uint256 public constant ESCALATION_STEP_BLOCKS = 75; // +5 minutes per tier (75 * 4s = 300s).
    uint256 public constant MAX_STEP_BLOCKS = 151_200; // 7 days max cycle wait (7 * 21,600 blocks).
    uint256 public constant INITIAL_POW_TARGET = type(uint256).max >> 12;
    uint256 public constant MIN_POW_TARGET = type(uint256).max >> 42;
    uint256 public constant MAX_MINED = EmissionSchedule.CAP;
    uint256 public constant MIN_BOND = 100 ether;
    uint256 public constant MAX_EFFECTIVE_BOND = 10_000 ether;
    uint256 public constant CLAIM_EPOCHS = 8;
    uint256 public constant SAMPLES = 4;
    uint256 public constant MIN_ROUNDS = 2048;
    uint256 public constant MAX_ROUNDS = 8192;
    uint256 public constant PENALTY_EPOCHS = 8;
    // Consensus ABI used by the patched Besu block reward processor.
    bytes32 public constant MINT_REQUESTED_SLOT = keccak256("kasturichain.rta.mint.requested.v1");
    bytes32 public constant MINT_FULFILLED_SLOT = keccak256("kasturichain.rta.mint.fulfilled.v1");
    bytes32 private constant WORK_DOMAIN = keccak256("KasturiChain Proof of Rta v3");

    AksharaCorpusRegistry public immutable registry;
    uint256 public immutable forkBlock;
    uint256 public immutable yearBlocks;
    uint256 public immutable endBlock; // Exclusive.
    uint256 public postedBonds;
    uint256 public minedPaid;
    uint256 public successfulEpochs;
    uint256 public successfulMinings;

    uint256 private anchorEpoch;
    uint256 private anchorStart;
    uint256 private nextEpochStart;
    uint256 private anchorTarget;

    struct Bond {
        uint128 amount;
        uint64 eligibleEpoch;
        uint64 unlockBlock;
    }

    struct Epoch {
        uint128 totalWeight;
        uint64 participants;
        uint64 start;
        uint64 end;
        uint64 budgetEnd;
        uint256 target;
    }

    struct RewardCredit {
        uint128 amount;
        uint128 checkpoint;
    }

    struct Sample {
        bytes chunk;
        bytes32[] siblings;
    }

    struct Challenge {
        bytes32 seed;
        bytes32 root;
        uint256 rounds;
        uint256 target;
        uint32 chunks;
        uint8 depth;
        uint32[4] indices;
    }

    mapping(address => Bond) public bonds;
    mapping(address => RewardCredit) public rewardCredits;
    mapping(uint256 => Epoch) public epochs;
    mapping(uint256 => mapping(address => uint128)) public weights;

    event Bonded(address indexed miner, uint256 amount, uint256 eligibleEpoch);
    event ExitRequested(address indexed miner, uint256 unlockBlock);
    event BondWithdrawn(address indexed miner, address indexed recipient, uint256 amount);
    event InvalidProofPenalized(uint256 indexed epoch, address indexed miner, uint256 unlockBlock);
    event ProofAccepted(uint256 indexed epoch, address indexed miner, uint256 weight, uint256 successfulEpochs);
    event GoldenEscalation(uint256 indexed tier, uint256 stepBlocks, uint256 nextTarget);
    event RewardRequested(uint256 indexed epoch, address indexed miner, uint256 amount);
    event RewardWithdrawn(address indexed miner, address indexed recipient, uint256 amount);

    constructor(AksharaCorpusRegistry corpusRegistry, uint256 activationBlock, uint256 annualBlocks) {
        if (
            activationBlock <= block.number || corpusRegistry.forkBlock() != activationBlock
                || annualBlocks < EPOCH_BLOCKS || annualBlocks % EPOCH_BLOCKS != 0
                || annualBlocks > EmissionSchedule.PRODUCTION_YEAR_BLOCKS
                || (block.chainid == 108108 && annualBlocks != EmissionSchedule.PRODUCTION_YEAR_BLOCKS)
        ) revert BadConfig();
        registry = corpusRegistry;
        forkBlock = activationBlock;
        yearBlocks = annualBlocks;
        endBlock = activationBlock + EmissionSchedule.YEARS * annualBlocks;
        anchorStart = activationBlock;
        nextEpochStart = activationBlock + EPOCH_BLOCKS;
        anchorTarget = INITIAL_POW_TARGET;
    }

    function stepBlocksForTier(uint256 tier) public pure returns (uint256) {
        uint256 step = EPOCH_BLOCKS + tier * ESCALATION_STEP_BLOCKS;
        return step > MAX_STEP_BLOCKS ? MAX_STEP_BLOCKS : step;
    }

    function targetForTier(uint256 tier) public pure returns (uint256 target) {
        target = INITIAL_POW_TARGET;
        uint256 steps = tier > 256 ? 256 : tier;
        for (uint256 i; i < steps; ++i) {
            target = (target * 9) / 10;
            if (target <= MIN_POW_TARGET) return MIN_POW_TARGET;
        }
        if (target < MIN_POW_TARGET) return MIN_POW_TARGET;
    }

    function _resolveEpoch()
        private
        view
        returns (uint256 epoch, uint256 wStart, uint256 wEnd, uint256 wNextStart, uint256 wTarget)
    {
        if (block.number < forkBlock) revert Inactive();
        uint256 nStart = nextEpochStart;
        if (block.number < nStart) {
            epoch = anchorEpoch;
            wStart = anchorStart;
            wEnd = Math.min(wStart + EPOCH_BLOCKS, endBlock);
            wNextStart = nStart;
            wTarget = anchorTarget;
        } else {
            uint256 tier = successfulEpochs / ESCALATION_INTERVAL;
            uint256 step = stepBlocksForTier(tier);
            uint256 k = (block.number - nStart) / step;
            epoch = anchorEpoch + 1 + k;
            wStart = nStart + k * step;
            wEnd = Math.min(wStart + EPOCH_BLOCKS, endBlock);
            wNextStart = wStart + step;
            wTarget = targetForTier(tier);
        }
    }

    function currentWindow()
        external
        view
        returns (
            uint256 epoch,
            uint256 start,
            uint256 activeEnd,
            uint256 nextStart,
            uint256 tier,
            uint256 target,
            bool activeNow
        )
    {
        (epoch, start, activeEnd, nextStart, target) = _resolveEpoch();
        tier = successfulEpochs / ESCALATION_INTERVAL;
        activeNow = block.number >= start && block.number < activeEnd;
    }

    function currentEpoch() public view returns (uint256 epoch) {
        (epoch,,,,) = _resolveEpoch();
    }

    function _projectEpochBounds(uint256 epoch) private view returns (uint256 start, uint256 end, uint256 bEnd) {
        Epoch memory stored = epochs[epoch];
        if (stored.start != 0) return (stored.start, stored.end, stored.budgetEnd);
        uint256 aEpoch = anchorEpoch;
        uint256 step = stepBlocksForTier(successfulEpochs / ESCALATION_INTERVAL);
        if (epoch == aEpoch) {
            start = anchorStart;
            bEnd = Math.min(nextEpochStart, endBlock);
        } else {
            if (epoch < aEpoch) revert WrongEpoch();
            start = nextEpochStart + (epoch - aEpoch - 1) * step;
            bEnd = Math.min(start + step, endBlock);
        }
        end = Math.min(start + EPOCH_BLOCKS, endBlock);
    }

    function epochStart(uint256 epoch) public view returns (uint256 start) {
        (start,,) = _projectEpochBounds(epoch);
    }

    function epochEnd(uint256 epoch) public view returns (uint256 end) {
        (, end,) = _projectEpochBounds(epoch);
    }

    function claimDeadline(uint256 epoch) public view returns (uint256) {
        return epochEnd(epoch) + CLAIM_EPOCHS * EPOCH_BLOCKS;
    }

    function budget(uint256 epoch) public view returns (uint256) {
        (uint256 start,, uint256 bEnd) = _projectEpochBounds(epoch);
        if (start >= endBlock || bEnd <= start) return 0;
        return EmissionSchedule.cumulative(bEnd - forkBlock, yearBlocks)
            - EmissionSchedule.cumulative(start - forkBlock, yearBlocks);
    }

    function emissionBefore(uint256 height) public view returns (uint256) {
        return height <= forkBlock ? 0 : EmissionSchedule.cumulative(height - forkBlock, yearBlocks);
    }

    function weightFor(uint256 amount) public pure returns (uint256) {
        return Math.sqrt(Math.min(amount, MAX_EFFECTIVE_BOND));
    }

    function bond() external payable {
        Bond storage position = bonds[msg.sender];
        if (position.amount != 0 || msg.value < MIN_BOND || msg.value > type(uint128).max || block.number >= endBlock) {
            revert BondUnavailable();
        }
        uint64 eligible = block.number < forkBlock ? 0 : uint64(currentEpoch() + 1);
        bonds[msg.sender] = Bond(uint128(msg.value), eligible, 0);
        postedBonds += msg.value;
        emit Bonded(msg.sender, msg.value, eligible);
    }

    function requestExit() external {
        Bond storage position = bonds[msg.sender];
        if (position.amount == 0 || position.unlockBlock != 0) revert BondUnavailable();
        uint256 unlock = block.number < forkBlock || block.number >= endBlock
            ? block.number + EPOCH_BLOCKS
            : epochEnd(currentEpoch()) + EPOCH_BLOCKS;
        position.unlockBlock = uint64(unlock);
        emit ExitRequested(msg.sender, unlock);
    }

    function withdrawBond(address payable recipient) external nonReentrant {
        _checkRecipient(recipient);
        Bond memory position = bonds[msg.sender];
        if (position.unlockBlock == 0 || block.number < position.unlockBlock) revert BondUnavailable();
        delete bonds[msg.sender];
        postedBonds -= position.amount;
        recipient.sendValue(position.amount);
        emit BondWithdrawn(msg.sender, recipient, position.amount);
    }

    function difficulty(uint256 epoch) public view returns (uint256) {
        uint256 previous = epoch == 0 ? 0 : epochs[epoch - 1].participants;
        return Math.min(MAX_ROUNDS, MIN_ROUNDS + 128 * previous);
    }

    function challenge(uint256 epoch, address miner) public view returns (Challenge memory task) {
        (uint256 activeEpoch, uint256 wStart, uint256 wEnd,, uint256 wTarget) = _resolveEpoch();
        if (epoch != activeEpoch || block.number >= wEnd || block.number >= endBlock) revert WrongEpoch();
        bytes32 anchor = blockhash(wStart - 1);
        if (anchor == 0) revert SeedUnavailable();
        AksharaCorpusRegistry.Corpus memory corpus = registry.corpusAt(epoch);
        task.root = corpus.root;
        task.rounds = difficulty(epoch);
        task.target = epochs[epoch].target != 0 ? epochs[epoch].target : wTarget;
        task.chunks = corpus.chunks;
        task.depth = corpus.depth;
        task.seed = keccak256(
            abi.encode(WORK_DOMAIN, block.chainid, address(this), epoch, miner, anchor, corpus.root, task.rounds, task.target)
        );
        uint256 mask = uint256(corpus.chunks) - 1;
        uint256 start = uint256(keccak256(abi.encode(task.seed, uint256(0)))) & mask;
        uint256 stride = (uint256(keccak256(abi.encode(task.seed, uint256(1)))) & mask) | 1;
        for (uint256 i; i < SAMPLES; ++i) task.indices[i] = uint32((start + i * stride) & mask);
    }

    function verify(uint256 epoch, address miner, bytes32 result, uint64 nonce, Sample[4] calldata samples)
        external
        view
        returns (bool)
    {
        return _verify(challenge(epoch, miner), result, nonce, samples);
    }

    function submit(uint256 epoch, bytes32 result, uint64 nonce, Sample[4] calldata samples)
        external
        nonReentrant
        returns (bool)
    {
        if (weights[epoch][msg.sender] != 0) revert AlreadySubmitted();
        (uint256 activeEpoch, uint256 wStart, uint256 wEnd, uint256 wNextStart, uint256 wTarget) = _resolveEpoch();
        if (epoch != activeEpoch || block.number >= wEnd || block.number >= endBlock) revert WrongEpoch();

        if (anchorEpoch != epoch) {
            anchorEpoch = epoch;
            anchorStart = wStart;
            nextEpochStart = wNextStart;
            anchorTarget = wTarget;
        }
        Epoch storage window = epochs[epoch];
        if (window.start == 0) {
            window.start = uint64(wStart);
            window.end = uint64(wEnd);
            window.budgetEnd = uint64(Math.min(wNextStart, endBlock));
            window.target = wTarget;
        }

        Challenge memory task = challenge(epoch, msg.sender);
        Bond memory position = bonds[msg.sender];
        if (position.amount == 0 || position.unlockBlock != 0 || epoch < position.eligibleEpoch) revert BondUnavailable();
        if (!_verify(task, result, nonce, samples)) {
            uint256 unlock = wEnd + PENALTY_EPOCHS * EPOCH_BLOCKS;
            bonds[msg.sender].unlockBlock = uint64(unlock);
            emit InvalidProofPenalized(epoch, msg.sender, unlock);
            return false;
        }
        uint128 weight = uint128(weightFor(position.amount));
        weights[epoch][msg.sender] = weight;
        window.totalWeight += weight;
        bool firstInEpoch = window.participants == 0;
        ++window.participants;
        ++successfulMinings;
        uint256 totalEpochs = successfulEpochs;
        if (firstInEpoch) {
            uint256 prevTier = totalEpochs / ESCALATION_INTERVAL;
            totalEpochs += 1;
            successfulEpochs = totalEpochs;
            uint256 nextTier = totalEpochs / ESCALATION_INTERVAL;
            if (nextTier > prevTier) {
                uint256 escalatedStep = stepBlocksForTier(nextTier);
                uint256 escalatedStart = wStart + escalatedStep;
                if (escalatedStart > nextEpochStart) {
                    nextEpochStart = escalatedStart;
                    window.budgetEnd = uint64(Math.min(escalatedStart, endBlock));
                }
                emit GoldenEscalation(nextTier, escalatedStep, targetForTier(nextTier));
            }
        }
        emit ProofAccepted(epoch, msg.sender, weight, totalEpochs);
        return true;
    }

    function _verify(Challenge memory task, bytes32 result, uint64 nonce, Sample[4] calldata samples)
        private
        pure
        returns (bool)
    {
        for (uint256 i; i < SAMPLES; ++i) {
            if (!_sampleMatches(samples[i], task.indices[i], task.depth, task.root)) return false;
        }
        bytes32 output = task.seed;
        uint256 rounds = task.rounds;
        assembly ("memory-safe") {
            mstore(0, output)
            // Keep the hash dependency identical and amortize loop control over eight rounds.
            for { let batches := shr(3, rounds) } batches { batches := sub(batches, 1) } {
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
                mstore(0, keccak256(0, 32))
            }
            for { let remaining := and(rounds, 7) } remaining { remaining := sub(remaining, 1) } {
                mstore(0, keccak256(0, 32))
            }
            output := mload(0)
        }
        if (output != result) return false;
        bytes32 powHash = keccak256(abi.encode(task.seed, output, nonce));
        return uint256(powHash) <= task.target;
    }

    function _sampleMatches(Sample calldata sample, uint256 index, uint256 depth, bytes32 root)
        private pure returns (bool)
    {
        bytes calldata chunk = sample.chunk;
        bytes32[] calldata siblings = sample.siblings;
        if (chunk.length != 1024 || siblings.length != depth) return false;

        bytes32 node;
        assembly ("memory-safe") {
            // Temporary memory beyond the free pointer is reused for the chunk, leaf and parents.
            let scratch := mload(0x40)
            calldatacopy(scratch, chunk.offset, 1024)
            let chunkHash := keccak256(scratch, 1024)
            mstore8(scratch, 0)
            mstore(add(scratch, 1), shl(224, index))
            mstore(add(scratch, 5), chunkHash)
            node := keccak256(scratch, 37)

            mstore8(scratch, 1)
            let left := add(scratch, 1)
            let right := add(scratch, 33)
            let end := add(siblings.offset, shl(5, depth))
            for { let cursor := siblings.offset } lt(cursor, end) { cursor := add(cursor, 32) } {
                let sibling := calldataload(cursor)
                switch and(index, 1)
                case 0 {
                    mstore(left, node)
                    mstore(right, sibling)
                }
                default {
                    mstore(left, sibling)
                    mstore(right, node)
                }
                node := keccak256(scratch, 65)
                index := shr(1, index)
            }
        }
        return node == root;
    }

    function mintRequested() public view returns (uint256) {
        return StorageSlot.getUint256Slot(MINT_REQUESTED_SLOT).value;
    }

    function mintFulfilled() public view returns (uint256) {
        return StorageSlot.getUint256Slot(MINT_FULFILLED_SLOT).value;
    }

    function claim(uint256 epoch) external returns (uint256 amount) {
        Epoch storage window = epochs[epoch];
        uint256 end = window.end;
        uint256 weight = weights[epoch][msg.sender];
        if (end == 0 || block.number < end || block.number >= end + CLAIM_EPOCHS * EPOCH_BLOCKS || weight == 0) {
            revert ClaimUnavailable();
        }
        delete weights[epoch][msg.sender];
        amount = Math.mulDiv(budget(epoch), weight, window.totalWeight);

        uint256 checkpoint = mintRequested() + amount;
        if (checkpoint > MAX_MINED) revert SupplyCapExceeded();
        StorageSlot.getUint256Slot(MINT_REQUESTED_SLOT).value = checkpoint;
        RewardCredit storage credit = rewardCredits[msg.sender];
        credit.amount += uint128(amount);
        credit.checkpoint = uint128(checkpoint);
        emit RewardRequested(epoch, msg.sender, amount);
    }

    // The user's issuance must be committed by the engine hook before it can fund a withdrawal.
    function withdrawRewards(address payable recipient) external nonReentrant {
        _checkRecipient(recipient);
        RewardCredit memory credit = rewardCredits[msg.sender];
        if (credit.amount == 0 || mintFulfilled() < credit.checkpoint ||
            address(this).balance < postedBonds + credit.amount) revert RewardNotFunded();
        delete rewardCredits[msg.sender];
        minedPaid += credit.amount;
        recipient.sendValue(credit.amount);
        emit RewardWithdrawn(msg.sender, recipient, credit.amount);
    }

    function _checkRecipient(address recipient) private view {
        if (recipient == address(0) || recipient == address(this) ||
            recipient == 0x000000000000000000000000000000000000dEaD) revert BadRecipient();
    }
}
