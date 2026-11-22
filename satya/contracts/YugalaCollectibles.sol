// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @notice Anyone can publish their own collectible and receive it in their wallet.
contract YugalaCollectibles is ERC721 {
    struct Collectible {
        string title;
        string description;
        string image;
    }

    mapping(uint256 => Collectible) public collectibles;
    mapping(uint256 => address) public creator;
    uint256 public totalMinted;

    error InvalidMetadata();
    event CollectibleMinted(uint256 indexed tokenId, address indexed creator);

    constructor() ERC721("Yugala Collectibles", "YUGALA-NFT") {}

    function mint(string calldata title, string calldata description, string calldata image) external returns (uint256 id) {
        if (bytes(title).length == 0 || bytes(title).length > 120 || bytes(description).length > 1200
            || bytes(image).length > 700 || !_validImage(image)) revert InvalidMetadata();
        id = ++totalMinted;
        collectibles[id] = Collectible(title, description, image);
        creator[id] = msg.sender;
        _safeMint(msg.sender, id);
        emit CollectibleMinted(id, msg.sender);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        Collectible storage item = collectibles[tokenId];
        return string.concat("data:application/json;base64,",Base64.encode(bytes(string.concat(
            '{"name":"',Strings.escapeJSON(item.title),'","description":"',Strings.escapeJSON(item.description),
            '","image":"',Strings.escapeJSON(item.image),'"}'
        ))));
    }

    function _validImage(string calldata value) private pure returns (bool) {
        bytes calldata data = bytes(value);
        if (data.length < 9) return false;
        bytes7 ipfs = bytes7(data[:7]);
        bytes8 https = bytes8(data[:8]);
        return ipfs == bytes7("ipfs://") || https == bytes8("https://");
    }
}
