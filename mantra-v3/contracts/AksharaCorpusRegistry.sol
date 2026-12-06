// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

contract AksharaCorpusRegistry is Ownable2Step {
    error BadCorpus();
    error BadActivation();
    error NoCorpus();

    uint256 public constant CHUNK_BYTES = 1024;
    uint256 public constant MIN_CHUNKS = 8;
    uint256 public constant MAX_CHUNKS = 1 << 24;
    uint256 public immutable forkBlock;

    struct Corpus {
        bytes32 root;
        uint64 startEpoch;
        uint32 chunks;
        uint8 depth;
        bytes32 manifestHash;
    }

    Corpus[] private corpora;

    event CorpusScheduled(uint64 indexed startEpoch, bytes32 indexed root, uint32 chunks, bytes32 manifestHash);

    constructor(address governor, uint256 activationBlock) Ownable(governor) {
        if (activationBlock <= block.number) revert BadActivation();
        forkBlock = activationBlock;
    }

    function schedule(uint64 startEpoch, bytes32 root, uint32 chunks, bytes32 manifestHash) external onlyOwner {
        if (root == 0 || manifestHash == 0 || chunks < MIN_CHUNKS || chunks > MAX_CHUNKS || chunks & (chunks - 1) != 0) {
            revert BadCorpus();
        }
        uint256 length = corpora.length;
        if (length == 0) {
            if (startEpoch != 0 || block.number + 1 >= forkBlock) revert BadActivation();
        } else {
            if (startEpoch <= corpora[length - 1].startEpoch || forkBlock + uint256(startEpoch) * 108 < block.number + 216) {
                revert BadActivation();
            }
        }
        uint8 depth;
        for (uint256 n = chunks; n > 1; n >>= 1) ++depth;
        corpora.push(Corpus(root, startEpoch, chunks, depth, manifestHash));
        emit CorpusScheduled(startEpoch, root, chunks, manifestHash);
    }

    function corpusAt(uint256 epoch) external view returns (Corpus memory) {
        uint256 high = corpora.length;
        if (high == 0) revert NoCorpus();
        uint256 low;
        while (high - low > 1) {
            uint256 mid = (low + high) >> 1;
            if (corpora[mid].startEpoch <= epoch) low = mid;
            else high = mid;
        }
        return corpora[low];
    }
}
