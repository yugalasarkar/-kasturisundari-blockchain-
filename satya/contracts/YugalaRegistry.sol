// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @notice Publisher-signed records. Digests commit to exact file bytes using SHA-256.
contract YugalaRegistry is ERC721 {
    enum Kind { Scripture, SacredArtifact, Image, History, Research }

    struct Record {
        Kind kind;
        bytes32 contentSha256;
        bytes32 metadataSha256;
        bytes32 previousId;
        uint64 publishedAt;
        string title;
        string contentUri;
        string metadataUri;
        bool hasNft;
    }

    address public immutable publisher;
    mapping(bytes32 => Record) private records;
    mapping(uint8 => bytes32[]) private byKind;

    error PublisherOnly();
    error InvalidRecord();
    error InvalidRevision();
    error ExistingRecord(bytes32 id);
    error RecordNotFound(bytes32 id);

    event RecordPublished(
        bytes32 indexed id,
        Kind indexed kind,
        address indexed publisher,
        bytes32 contentSha256,
        bytes32 metadataSha256,
        bytes32 previousId,
        bool hasNft
    );

    constructor(address authorizedPublisher) ERC721(unicode"Yugala Sacred Heritage", "YUGALA") {
        if (authorizedPublisher == address(0)) revert InvalidRecord();
        publisher = authorizedPublisher;
    }

    function recordId(Kind kind, bytes32 contentSha256) public pure returns (bytes32) {
        return keccak256(abi.encode(kind, contentSha256));
    }

    function getRecord(bytes32 id) external view returns (Record memory) {
        if (records[id].contentSha256 == bytes32(0)) revert RecordNotFound(id);
        return records[id];
    }

    function recordCount(Kind kind) external view returns (uint256) {
        return byKind[uint8(kind)].length;
    }

    function recordAt(Kind kind, uint256 index) external view returns (bytes32) {
        return byKind[uint8(kind)][index];
    }

    function publish(
        Kind kind,
        bytes32 contentSha256,
        bytes32 metadataSha256,
        bytes32 previousId,
        string calldata title,
        string calldata contentUri,
        string calldata metadataUri,
        bool mintNft
    ) external returns (bytes32 id) {
        if (msg.sender != publisher) revert PublisherOnly();
        if (contentSha256 == bytes32(0) || bytes(title).length == 0 || bytes(title).length > 240
            || !_acceptedUri(contentUri) || bytes(contentUri).length > 512) revert InvalidRecord();
        if (metadataSha256 == bytes32(0)) {
            if (bytes(metadataUri).length != 0
                || kind == Kind.SacredArtifact || kind == Kind.History || kind == Kind.Research) revert InvalidRecord();
        } else if (!_acceptedUri(metadataUri) || bytes(metadataUri).length > 512) {
            revert InvalidRecord();
        }
        if (mintNft && (
            (kind != Kind.SacredArtifact && kind != Kind.Image)
            || metadataSha256 == bytes32(0)
            || !_startsWith(contentUri, "ipfs://")
            || !_startsWith(metadataUri, "ipfs://")
        )) revert InvalidRecord();

        id = recordId(kind, contentSha256);
        if (records[id].contentSha256 != bytes32(0)) revert ExistingRecord(id);
        if (previousId != bytes32(0)
            && (records[previousId].contentSha256 == bytes32(0) || records[previousId].kind != kind)) {
            revert InvalidRevision();
        }

        records[id] = Record(kind, contentSha256, metadataSha256, previousId, uint64(block.timestamp),
            title, contentUri, metadataUri, mintNft);
        byKind[uint8(kind)].push(id);
        emit RecordPublished(id, kind, msg.sender, contentSha256, metadataSha256, previousId, mintNft);

        if (mintNft) _safeMint(publisher, uint256(id));
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return records[bytes32(tokenId)].metadataUri;
    }

    function _acceptedUri(string calldata uri) private pure returns (bool) {
        return _startsWith(uri, "ipfs://") || _startsWith(uri, "https://");
    }

    function _startsWith(string calldata value, bytes memory prefix) private pure returns (bool) {
        bytes calldata data = bytes(value);
        if (data.length <= prefix.length) return false;
        for (uint256 i; i < prefix.length; ++i) {
            if (data[i] != prefix[i]) return false;
        }
        return true;
    }
}
