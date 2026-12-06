// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev Besu 26.11.1 signs keccak256(RLP(header)) with an empty QBFT commit list.
library QbftCommitEvidence {
    error MalformedHeader();

    struct Item {
        uint256 start;
        uint256 length;
        bool list;
    }

    struct Commit {
        bytes32 parentHash;
        uint64 height;
        uint32 round;
        address signer;
    }

    function decode(bytes calldata header, bytes calldata seal) internal pure returns (Commit memory commit) {
        if (header.length > 1024 || seal.length != 65) revert MalformedHeader();
        Item memory fields = _item(header, 0);
        if (!fields.list || fields.start + fields.length != header.length) revert MalformedHeader();
        uint256 position = fields.start;
        uint256 count;
        while (position < header.length) {
            Item memory field = _item(header, position);
            if (field.list || count > 22) revert MalformedHeader();
            if (count == 0) {
                if (field.length != 32) revert MalformedHeader();
                commit.parentHash = bytes32(header[field.start:field.start + 32]);
            } else if (count == 8) {
                commit.height = uint64(_scalar(header, field, 8));
            } else if (count == 12) {
                commit.round = _round(header[field.start:field.start + field.length]);
            }
            position = field.start + field.length;
            ++count;
        }
        if (count < 15) revert MalformedHeader();
        uint8 v = uint8(seal[64]);
        if (v > 1) revert MalformedHeader();
        commit.signer = ECDSA.recover(keccak256(header), v + 27, bytes32(seal[:32]), bytes32(seal[32:64]));
    }

    function _round(bytes calldata extra) private pure returns (uint32) {
        Item memory list = _item(extra, 0);
        if (!list.list || list.start + list.length != extra.length) revert MalformedHeader();
        Item memory vanity = _item(extra, list.start);
        if (vanity.list || vanity.length != 32) revert MalformedHeader();
        uint256 position = vanity.start + vanity.length;
        // Contract mode has empty validator and vote lists, and the seal preimage omits all seals.
        if (position + 2 >= extra.length || extra[position] != 0xc0 || extra[position + 1] != 0xc0) revert MalformedHeader();
        Item memory round = _item(extra, position + 2);
        uint256 sealList = round.start + round.length;
        if (sealList + 1 != extra.length || extra[sealList] != 0xc0) revert MalformedHeader();
        uint256 number = _scalar(extra, round, 4);
        if (number > uint256(uint32(type(int32).max))) revert MalformedHeader();
        return uint32(number);
    }

    function _scalar(bytes calldata data, Item memory field, uint256 maxWidth) private pure returns (uint256 value) {
        if (field.list || field.length > maxWidth) revert MalformedHeader();
        if (field.length != 0 && data[field.start] == 0) revert MalformedHeader();
        for (uint256 i; i < field.length; ++i) value = (value << 8) | uint8(data[field.start + i]);
    }

    function _item(bytes calldata data, uint256 position) private pure returns (Item memory item) {
        if (position >= data.length) revert MalformedHeader();
        uint256 prefix = uint8(data[position]);
        if (prefix < 0x80) return Item(position, 1, false);
        item.list = prefix >= 0xc0;
        uint256 base = item.list ? 0xc0 : 0x80;
        uint256 length = prefix - base;
        item.start = position + 1;
        if (length > 55) {
            uint256 bytesOfLength = length - 55;
            if (bytesOfLength > 2 || item.start + bytesOfLength > data.length || data[item.start] == 0) revert MalformedHeader();
            length = 0;
            for (uint256 i; i < bytesOfLength; ++i) length = (length << 8) | uint8(data[item.start + i]);
            if (length <= 55) revert MalformedHeader();
            item.start += bytesOfLength;
        }
        if (item.start + length > data.length) revert MalformedHeader();
        if (!item.list && length == 1 && uint8(data[item.start]) < 0x80) revert MalformedHeader();
        item.length = length;
    }
}
