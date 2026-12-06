// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract FounderTimelockVault is ReentrancyGuard {
    using Address for address payable;

    error BadSchedule();
    error NothingReleasable();

    address payable public immutable beneficiary;
    uint64 public immutable start;
    uint64 public immutable cliff;
    uint64 public immutable end;
    uint256 public immutable allocation;
    uint256 public released;

    event Released(uint256 amount);

    constructor(address payable recipient, uint64 startTime, uint64 cliffTime, uint64 endTime) payable {
        if (
            recipient == address(0) || recipient == address(this) || msg.value == 0 || startTime < block.timestamp
                || startTime > cliffTime || cliffTime > endTime || endTime <= startTime
        ) revert BadSchedule();
        beneficiary = recipient;
        start = startTime;
        cliff = cliffTime;
        end = endTime;
        allocation = msg.value;
    }

    function vestedAt(uint256 timestamp) public view returns (uint256) {
        if (timestamp < cliff) return 0;
        if (timestamp >= end) return allocation;
        return Math.mulDiv(allocation, timestamp - start, end - start);
    }

    function release() external nonReentrant {
        uint256 amount = vestedAt(block.timestamp) - released;
        if (amount == 0) revert NothingReleasable();
        released += amount;
        beneficiary.sendValue(amount);
        emit Released(amount);
    }
}
