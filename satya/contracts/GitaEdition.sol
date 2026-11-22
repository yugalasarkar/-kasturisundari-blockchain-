// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @dev The deployed runtime is STOP followed by immutable archive bytes.
contract EditionChunk {
    constructor(bytes memory runtimeCode) {
        assembly ("memory-safe") {
            return(add(runtimeCode, 32), mload(runtimeCode))
        }
    }
}

/// @notice The original Sanskrit edition, its official cover and its marketplace.
contract GitaEdition is ERC721 {
    address public publisher;
    address public market;
    bytes32 public editionSha256;
    bytes32 public archiveSha256;
    bytes32 public coverSha256;
    uint256 public archiveLength;
    string private coverMetadata;
    address[] public chunks;

    error PublisherOnly();
    error PublicationFeeMustBeZero();
    error InvalidArchive();

    event EditionPublished(bytes32 indexed editionDigest, address indexed publisher, address market);

    constructor(
        address authorizedPublisher,
        bytes32 editionDigest,
        bytes32 archiveDigest,
        bytes32 coverDigest,
        string memory metadataUri,
        address marketplace,
        bytes[] memory archiveChunks
    ) ERC721(unicode"Śrīmad Bhagavad Gītā · Yugala", "YUGALA-GITA") {
        if (msg.sender != authorizedPublisher) revert PublisherOnly();
        if (block.basefee != 0 || tx.gasprice != 0) revert PublicationFeeMustBeZero();
        if (editionDigest == 0 || archiveDigest == 0 || coverDigest == 0
            || marketplace.code.length == 0 || archiveChunks.length == 0 || archiveChunks.length > 3) revert InvalidArchive();
        publisher = authorizedPublisher;
        editionSha256 = editionDigest;
        coverSha256 = coverDigest;
        coverMetadata = metadataUri;
        bytes memory archive;
        for (uint256 i; i < archiveChunks.length; ++i) {
            bytes memory part = archiveChunks[i];
            if (part.length == 0 || part.length > 24000) revert InvalidArchive();
            archive = bytes.concat(archive, part);
            chunks.push(address(new EditionChunk(bytes.concat(hex"00", part))));
        }
        if (sha256(archive) != archiveDigest) revert InvalidArchive();
        archiveSha256 = archiveDigest;
        archiveLength = archive.length;

        market = marketplace;
        emit EditionPublished(editionDigest, authorizedPublisher, market);
        _safeMint(authorizedPublisher, 1);
    }

    function chunkCount() external view returns (uint256) {
        return chunks.length;
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return coverMetadata;
    }
}
