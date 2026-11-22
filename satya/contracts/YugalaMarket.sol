// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Fixed-price ERC-721 sales for native NILA. Sellers keep custody until a sale.
contract YugalaMarket is ReentrancyGuard {
    enum Status { None, Listed, Sold, Cancelled }
    struct Listing {
        address collection;
        uint256 tokenId;
        address seller;
        uint256 price;
        Status status;
    }

    uint256 public listingCount;
    mapping(uint256 => Listing) public listings;
    mapping(address => mapping(uint256 => uint256)) public currentListing;
    mapping(address => uint256) public proceeds;

    error InvalidListing();
    error ApprovalRequired();
    error WrongPayment();
    error WithdrawalFailed();

    event Listed(uint256 indexed id, address indexed collection, uint256 indexed tokenId, address seller, uint256 price);
    event Cancelled(uint256 indexed id);
    event Sold(uint256 indexed id, address indexed buyer, address indexed seller, uint256 price);
    event Withdrawn(address indexed seller, uint256 amount);

    function list(address collection, uint256 tokenId, uint256 price) external nonReentrant returns (uint256 id) {
        if (price == 0 || !IERC165(collection).supportsInterface(type(IERC721).interfaceId)) revert InvalidListing();
        IERC721 nft = IERC721(collection);
        if (nft.ownerOf(tokenId) != msg.sender) revert InvalidListing();
        if (!_approved(nft, tokenId, msg.sender)) revert ApprovalRequired();

        uint256 before = currentListing[collection][tokenId];
        if (before != 0) {
            if (listings[before].seller == msg.sender) revert InvalidListing();
            listings[before].status = Status.Cancelled;
            emit Cancelled(before);
        }
        id = ++listingCount;
        listings[id] = Listing(collection, tokenId, msg.sender, price, Status.Listed);
        currentListing[collection][tokenId] = id;
        emit Listed(id, collection, tokenId, msg.sender, price);
    }

    function cancel(uint256 id) external nonReentrant {
        Listing storage item = listings[id];
        if (item.status != Status.Listed || item.seller != msg.sender) revert InvalidListing();
        item.status = Status.Cancelled;
        delete currentListing[item.collection][item.tokenId];
        emit Cancelled(id);
    }

    function buy(uint256 id) external payable nonReentrant {
        Listing storage item = listings[id];
        if (item.status != Status.Listed) revert InvalidListing();
        if (msg.value != item.price) revert WrongPayment();
        IERC721 nft = IERC721(item.collection);
        if (nft.ownerOf(item.tokenId) != item.seller) revert InvalidListing();
        if (!_approved(nft, item.tokenId, item.seller)) revert ApprovalRequired();

        item.status = Status.Sold;
        delete currentListing[item.collection][item.tokenId];
        proceeds[item.seller] += msg.value;
        nft.safeTransferFrom(item.seller, msg.sender, item.tokenId);
        emit Sold(id, msg.sender, item.seller, msg.value);
    }

    function withdraw() external nonReentrant {
        uint256 amount = proceeds[msg.sender];
        if (amount == 0) revert WithdrawalFailed();
        delete proceeds[msg.sender];
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert WithdrawalFailed();
        emit Withdrawn(msg.sender, amount);
    }

    function _approved(IERC721 nft, uint256 tokenId, address seller) private view returns (bool) {
        return nft.getApproved(tokenId) == address(this) || nft.isApprovedForAll(seller, address(this));
    }
}
