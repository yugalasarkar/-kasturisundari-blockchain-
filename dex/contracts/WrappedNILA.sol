// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract WrappedNILA is ERC20 {
    error WithdrawalFailed();

    constructor() ERC20("Wrapped NILA", "WNILA") {}

    receive() external payable {
        deposit();
    }

    function deposit() public payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        (bool paid,) = payable(msg.sender).call{value: amount}("");
        if (!paid) revert WithdrawalFailed();
    }
}
