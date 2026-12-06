// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {QbftCommitEvidence} from "./QbftCommitEvidence.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract KasturiValidatorContract is EIP712, ReentrancyGuard {
    using Address for address payable;

    error InvalidConfiguration();
    error InvalidBond();
    error InvalidCandidate();
    error InvalidRoster();
    error InvalidSignatures();
    error InvalidEvidence();
    error TooEarly();
    error PendingRotation();

    address private constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant MIN_BOND = 1_000 ether;
    uint256 public constant HEARTBEAT_BLOCKS = 108;
    uint256 public constant VOTE_BLOCKS = 216;
    uint256 public constant ROTATION_DELAY = 216;
    uint256 public constant ROTATION_LIFETIME = 432;
    uint256 public constant EVIDENCE_BLOCKS = 7 * 21_600;
    bytes32 public constant VOTE_TYPEHASH =
        keccak256("RotationVote(uint64 version,uint64 ballot,address outgoing,address incoming)");

    struct Position {
        uint128 bond;
        uint64 readySince;
        uint64 lastHeartbeat;
        uint64 withdrawAfter;
        uint8 consecutive;
    }

    struct Rotation {
        address outgoing;
        address incoming;
        uint64 executeAfter;
        uint64 expiresAt;
    }

    struct RotationVote {
        uint64 version;
        uint64 ballot;
        address outgoing;
        address incoming;
    }

    uint256 public immutable forkBlock;
    uint64 public rosterVersion = 1;
    address[4] private validators;
    Rotation public rotation;

    mapping(address => Position) public positions;
    mapping(address => bool) public active;
    mapping(uint64 => mapping(address => bool)) public memberAtVersion;
    mapping(uint64 => uint64) public rosterBegins;
    mapping(uint64 => uint64) public rosterEnds;
    mapping(bytes32 => bool) public equivocationUsed;
    mapping(address => uint64) public votingSuspendedUntil;
    address[3] private rotationSigners;

    event ValidatorBonded(address indexed validator, uint256 amount);
    event Heartbeat(address indexed candidate, uint256 indexed period, uint256 consecutive);
    event RotationQueued(uint256 indexed version, address indexed outgoing, address indexed incoming, uint256 executeAfter);
    event RotationActivated(uint256 indexed version, address indexed outgoing, address indexed incoming);
    event RotationExpired(address indexed outgoing, address indexed incoming);
    event ValidatorExitRequested(address indexed validator, uint256 withdrawAfter);
    event ValidatorBondWithdrawn(address indexed validator, address indexed recipient, uint256 amount);
    event NativeCommitPenalized(address indexed validator, uint64 indexed height, uint32 indexed round, uint256 suspendedUntil);
    event EquivocationPenalized(address indexed validator, uint64 indexed version, uint64 indexed ballot, uint256 suspendedUntil);

    constructor(address[4] memory currentValidators, uint256 activationBlock) EIP712("KasturiValidatorContract", "1") {
        if (activationBlock <= block.number) revert InvalidConfiguration();
        forkBlock = activationBlock;
        rosterBegins[1] = uint64(block.number);
        for (uint256 i; i < 4; ++i) {
            address validator = currentValidators[i];
            if (validator == address(0) || validator == DEAD_ADDRESS || active[validator]) revert InvalidConfiguration();
            validators[i] = validator;
            active[validator] = true;
            memberAtVersion[1][validator] = true;
        }
    }

    // The Besu QBFT ABI expects a dynamic address[] and reads this from the parent state.
    function getValidators() external view returns (address[] memory roster) {
        roster = new address[](4);
        for (uint256 i; i < 4; ++i) roster[i] = validators[i];
    }

    function readyForFork() external view returns (bool) {
        for (uint256 i; i < 4; ++i) if (!_canVote(validators[i])) return false;
        return true;
    }

    function bond() external payable {
        Position storage position = positions[msg.sender];
        if (position.bond != 0 || block.number < votingSuspendedUntil[msg.sender]
            || msg.value < MIN_BOND || msg.value > type(uint128).max) revert InvalidBond();
        uint64 period = uint64(block.number / HEARTBEAT_BLOCKS);
        positions[msg.sender] = Position(uint128(msg.value), period, period, 0, 1);
        emit ValidatorBonded(msg.sender, msg.value);
        emit Heartbeat(msg.sender, period, 1);
    }

    function heartbeat() external {
        Position storage position = positions[msg.sender];
        if (position.bond < MIN_BOND || position.withdrawAfter != 0) revert InvalidBond();
        uint64 period = uint64(block.number / HEARTBEAT_BLOCKS);
        if (period == position.lastHeartbeat) revert TooEarly();
        if (period != position.lastHeartbeat + 1) {
            position.readySince = period;
            position.consecutive = 1;
        } else if (position.consecutive < 3) {
            ++position.consecutive;
        }
        position.lastHeartbeat = period;
        emit Heartbeat(msg.sender, period, position.consecutive);
    }

    function eligible(address candidate) public view returns (bool) {
        Position memory position = positions[candidate];
        uint256 period = block.number / HEARTBEAT_BLOCKS;
        return !active[candidate] && block.number >= votingSuspendedUntil[candidate] && position.bond >= MIN_BOND && position.withdrawAfter == 0
            && position.consecutive == 3 && uint256(position.lastHeartbeat) + 1 >= period
            && period >= uint256(position.readySince) + 2;
    }

    function currentBallot() public view returns (uint64) {
        return uint64(block.number / VOTE_BLOCKS);
    }

    function voteDigest(RotationVote calldata vote) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(VOTE_TYPEHASH, vote.version, vote.ballot, vote.outgoing, vote.incoming)));
    }

    function queueRotation(RotationVote calldata vote, bytes[3] calldata signatures) external {
        if (block.number < forkBlock) revert TooEarly();
        if (rotation.incoming != address(0)) revert PendingRotation();
        if (vote.version != rosterVersion || vote.ballot != currentBallot() || !active[vote.outgoing]) {
            revert InvalidRoster();
        }
        if (!eligible(vote.incoming)) revert InvalidCandidate();
        bytes32 digest = voteDigest(vote);
        address previous;
        for (uint256 i; i < 3; ++i) {
            address signer = ECDSA.recover(digest, signatures[i]);
            if (signer <= previous || !_canVote(signer)) revert InvalidSignatures();
            rotationSigners[i] = signer;
            previous = signer;
        }
        uint64 executeAfter = uint64(block.number + ROTATION_DELAY);
        rotation = Rotation(vote.outgoing, vote.incoming, executeAfter, executeAfter + uint64(ROTATION_LIFETIME));
        emit RotationQueued(rosterVersion, vote.outgoing, vote.incoming, executeAfter);
    }

    function activateRotation() external {
        Rotation memory change = rotation;
        if (change.incoming == address(0) || block.number < change.executeAfter) revert TooEarly();
        if (block.number >= change.expiresAt || !eligible(change.incoming)) revert InvalidCandidate();
        for (uint256 i; i < 3; ++i) {
            if (!_canVote(rotationSigners[i])) revert InvalidSignatures();
        }
        delete rotationSigners;
        delete rotation;
        rosterEnds[rosterVersion] = uint64(block.number);
        ++rosterVersion;
        rosterBegins[rosterVersion] = uint64(block.number);
        active[change.outgoing] = false;
        active[change.incoming] = true;
        for (uint256 i; i < 4; ++i) {
            if (validators[i] == change.outgoing) validators[i] = change.incoming;
            memberAtVersion[rosterVersion][validators[i]] = true;
        }
        emit RotationActivated(rosterVersion, change.outgoing, change.incoming);
    }

    function clearExpiredRotation() external {
        Rotation memory change = rotation;
        if (change.incoming == address(0)) revert TooEarly();
        bool broken = !_canVote(rotationSigners[0]) || !_canVote(rotationSigners[1]) || !_canVote(rotationSigners[2]);
        if (!broken && block.number < change.expiresAt) revert TooEarly();
        delete rotationSigners;
        delete rotation;
        emit RotationExpired(change.outgoing, change.incoming);
    }

    function requestExit() external {
        Position storage position = positions[msg.sender];
        if (active[msg.sender] || position.bond == 0 || position.withdrawAfter != 0) revert InvalidBond();
        position.withdrawAfter = uint64(block.number + EVIDENCE_BLOCKS + VOTE_BLOCKS);
        emit ValidatorExitRequested(msg.sender, position.withdrawAfter);
    }

    function withdrawBond(address payable recipient) external nonReentrant {
        if (recipient == address(0) || recipient == address(this) || recipient == DEAD_ADDRESS) revert InvalidBond();
        Position memory position = positions[msg.sender];
        if (active[msg.sender] || position.withdrawAfter == 0 || block.number < position.withdrawAfter || block.number < votingSuspendedUntil[msg.sender]) revert InvalidBond();
        delete positions[msg.sender];
        recipient.sendValue(position.bond);
        emit ValidatorBondWithdrawn(msg.sender, recipient, position.bond);
    }

    function nativeCommit(bytes calldata header, bytes calldata seal)
        external pure returns (QbftCommitEvidence.Commit memory)
    {
        return QbftCommitEvidence.decode(header, seal);
    }

    // Both native seals must commit to different blocks at the same height and round on this chain.
    function penalizeNativeCommit(
        uint64 version,
        bytes calldata headerA,
        bytes calldata sealA,
        bytes calldata headerB,
        bytes calldata sealB
    ) external nonReentrant {
        QbftCommitEvidence.Commit memory a = QbftCommitEvidence.decode(headerA, sealA);
        QbftCommitEvidence.Commit memory b = QbftCommitEvidence.decode(headerB, sealB);
        if (
            a.signer != b.signer || a.height != b.height || a.round != b.round || a.parentHash != b.parentHash
                || keccak256(headerA) == keccak256(headerB) || a.height < forkBlock || a.height >= block.number
                || a.parentHash == 0 || blockhash(a.height - 1) != a.parentHash
                || a.height <= rosterBegins[version]
                || (rosterEnds[version] != 0 && a.height > rosterEnds[version])
                || !memberAtVersion[version][a.signer]
        ) revert InvalidEvidence();
        bytes32 offense = keccak256(abi.encode("QBFT", a.height, a.round, a.signer));
        uint64 until = _suspend(a.signer, offense);
        emit NativeCommitPenalized(a.signer, a.height, a.round, until);
    }

    // Two different signed rotations in the same roster and ballot are objective evidence.
    function penalizeEquivocation(
        RotationVote calldata first,
        bytes calldata firstSignature,
        RotationVote calldata second,
        bytes calldata secondSignature
    ) external nonReentrant {
        if (
            first.version != second.version || first.ballot != second.ballot
                || (first.outgoing == second.outgoing && first.incoming == second.incoming)
        ) revert InvalidEvidence();
        address signer = ECDSA.recover(voteDigest(first), firstSignature);
        if (signer != ECDSA.recover(voteDigest(second), secondSignature)) revert InvalidEvidence();
        uint256 begin = uint256(first.ballot) * VOTE_BLOCKS;
        uint256 end = begin + VOTE_BLOCKS;
        uint64 termEnd = rosterEnds[first.version];
        if (
            !memberAtVersion[first.version][signer] || !memberAtVersion[first.version][first.outgoing]
                || !memberAtVersion[first.version][second.outgoing]
                || first.incoming == address(0) || second.incoming == address(0)
                || memberAtVersion[first.version][first.incoming] || memberAtVersion[first.version][second.incoming]
                || end <= rosterBegins[first.version] || (termEnd != 0 && begin >= termEnd)
                || block.number < begin || block.number >= end + EVIDENCE_BLOCKS
        ) revert InvalidEvidence();
        bytes32 offense = keccak256(abi.encode(first.version, first.ballot, signer));
        uint64 until = _suspend(signer, offense);
        emit EquivocationPenalized(signer, first.version, first.ballot, until);
    }

    function _canVote(address validator) private view returns (bool) {
        return active[validator] && positions[validator].bond >= MIN_BOND && block.number >= votingSuspendedUntil[validator];
    }

    function _suspend(address signer, bytes32 offense) private returns (uint64 until) {
        if (equivocationUsed[offense] || positions[signer].bond == 0) revert InvalidEvidence();
        equivocationUsed[offense] = true;
        until = uint64(block.number + EVIDENCE_BLOCKS + VOTE_BLOCKS);
        votingSuspendedUntil[signer] = until;
    }
}
