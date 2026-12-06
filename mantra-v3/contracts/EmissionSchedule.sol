// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

library EmissionSchedule {
    uint256 internal constant EPOCH_BLOCKS = 108;
    uint256 internal constant YEARS = 500;
    uint256 internal constant CAP = 20_000_000 ether;
    uint256 internal constant PRODUCTION_YEAR_BLOCKS = 7_884_000;

    function step(uint256 yearBlocks) internal pure returns (uint256) {
        return CAP / (yearBlocks * YEARS * (YEARS + 1) / 2);
    }

    // Number of rewarded blocks counted from activation, with the end excluded.
    function cumulative(uint256 blocksElapsed, uint256 yearBlocks) internal pure returns (uint256) {
        uint256 fullYears = blocksElapsed / yearBlocks;
        if (fullYears >= YEARS) return CAP;
        uint256 partialYear = blocksElapsed % yearBlocks;
        uint256 completedRates = fullYears * (2 * YEARS + 1 - fullYears) / 2;
        uint256 rateStep = step(yearBlocks);
        uint256 weightedBlocks = completedRates * yearBlocks + (YEARS - fullYears) * partialYear;
        uint256 result = rateStep * weightedBlocks;
        if (fullYears == YEARS - 1) {
            uint256 remainder = CAP - rateStep * yearBlocks * YEARS * (YEARS + 1) / 2;
            uint256 extraBlocks = remainder % yearBlocks;
            result += (remainder / yearBlocks) * partialYear + (partialYear < extraBlocks ? partialYear : extraBlocks);
        }
        return result;
    }
}
