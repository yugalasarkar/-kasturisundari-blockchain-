// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Isolated migration rehearsal. The escrow is permanent on the disposable chain.
contract PaniniInboxLab {
    error IsolatedChainOnly();
    error InvalidLock();
    error InvalidEnvelope();
    error OrderingClosed();
    error NotCoordinator();

    uint256 public constant MAX_ENVELOPE_BYTES = 18_000;
    uint256 public constant MAX_LOCKED = 21_000_000 ether;
    uint256 public totalLocked;
    address public coordinator;
    bool public closed;

    event Locked(bytes32 indexed recipient, address indexed legacyOwner, uint256 amount);
    event Submitted(bytes envelope);
    event Closed();

    constructor() {
        if (block.chainid != 31_337 && block.chainid != 271_828) revert IsolatedChainOnly();
        coordinator = msg.sender;
    }

    function lock(bytes32 recipient) external payable {
        if (closed) revert OrderingClosed();
        if (recipient == bytes32(0) || msg.value == 0 || msg.value > MAX_LOCKED - totalLocked) revert InvalidLock();
        totalLocked += msg.value;
        emit Locked(recipient, msg.sender, msg.value);
    }

    /// @dev Any relay may publish a command. Wallet authorization happens in the native ledger.
    function submit(bytes calldata envelope) external {
        if (closed) revert OrderingClosed();
        if (envelope.length == 0 || envelope.length > MAX_ENVELOPE_BYTES) revert InvalidEnvelope();
        emit Submitted(envelope);
    }

    /// @notice Ends the rehearsal inbox while its parent chain keeps producing blocks.
    function close() external {
        if (msg.sender != coordinator) revert NotCoordinator();
        if (closed) revert OrderingClosed();
        closed = true;
        emit Closed();
    }
}
