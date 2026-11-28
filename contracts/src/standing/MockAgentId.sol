// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract MockAgentId {
    address public immutable admin;

    mapping(uint256 => address) private _owners;
    mapping(address => uint256[]) private _ownedTokens;
    mapping(uint256 => uint256) private _ownedTokensIndex;
    uint256[] private _allTokens;
    mapping(uint256 => uint256) private _allTokensIndex;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);

    error NotAdmin();
    error InvalidOwner();
    error InvalidRecipient();
    error TokenAlreadyMinted();
    error NonexistentToken();
    error IndexOutOfBounds();
    error NonTransferable();

    constructor() {
        admin = msg.sender;
    }

    function name() external pure returns (string memory) {
        return "Mock Binance Agent ID";
    }

    function symbol() external pure returns (string memory) {
        return "AI";
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        if (_owners[tokenId] == address(0)) revert NonexistentToken();
        return string(abi.encodePacked("urn:standing:mock-agent-id:", _toString(tokenId)));
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7
            || interfaceId == 0x80ac58cd
            || interfaceId == 0x5b5e139f
            || interfaceId == 0x780e9d63;
    }

    function totalSupply() external view returns (uint256) {
        return _allTokens.length;
    }

    function tokenByIndex(uint256 index) external view returns (uint256) {
        if (index >= _allTokens.length) revert IndexOutOfBounds();
        return _allTokens[index];
    }

    function mint(address to, uint256 tokenId) external {
        if (msg.sender != admin) revert NotAdmin();
        if (to == address(0)) revert InvalidRecipient();
        if (_owners[tokenId] != address(0)) revert TokenAlreadyMinted();
        _owners[tokenId] = to;
        _ownedTokensIndex[tokenId] = _ownedTokens[to].length;
        _ownedTokens[to].push(tokenId);
        _allTokensIndex[tokenId] = _allTokens.length;
        _allTokens.push(tokenId);
        emit Transfer(address(0), to, tokenId);
    }

    function burn(uint256 tokenId) external {
        if (msg.sender != admin) revert NotAdmin();
        address owner = _owners[tokenId];
        if (owner == address(0)) revert NonexistentToken();

        uint256 lastOwnerIndex = _ownedTokens[owner].length - 1;
        uint256 ownerTokenIndex = _ownedTokensIndex[tokenId];
        if (ownerTokenIndex != lastOwnerIndex) {
            uint256 lastOwnerTokenId = _ownedTokens[owner][lastOwnerIndex];
            _ownedTokens[owner][ownerTokenIndex] = lastOwnerTokenId;
            _ownedTokensIndex[lastOwnerTokenId] = ownerTokenIndex;
        }
        _ownedTokens[owner].pop();
        delete _ownedTokensIndex[tokenId];

        uint256 lastAllIndex = _allTokens.length - 1;
        uint256 allTokenIndex = _allTokensIndex[tokenId];
        if (allTokenIndex != lastAllIndex) {
            uint256 lastAllTokenId = _allTokens[lastAllIndex];
            _allTokens[allTokenIndex] = lastAllTokenId;
            _allTokensIndex[lastAllTokenId] = allTokenIndex;
        }
        _allTokens.pop();
        delete _allTokensIndex[tokenId];

        delete _owners[tokenId];
        emit Transfer(owner, address(0), tokenId);
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        address owner = _owners[tokenId];
        if (owner == address(0)) revert NonexistentToken();
        return owner;
    }

    function balanceOf(address owner) external view returns (uint256) {
        if (owner == address(0)) revert InvalidOwner();
        return _ownedTokens[owner].length;
    }

    function tokenOfOwnerByIndex(address owner, uint256 index) external view returns (uint256) {
        if (owner == address(0)) revert InvalidOwner();
        if (index >= _ownedTokens[owner].length) revert IndexOutOfBounds();
        return _ownedTokens[owner][index];
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        if (_owners[tokenId] == address(0)) revert NonexistentToken();
        return address(0);
    }

    function isApprovedForAll(address, address) external pure returns (bool) {
        return false;
    }

    function transferFrom(address, address, uint256) external pure {
        revert NonTransferable();
    }

    function safeTransferFrom(address, address, uint256) external pure {
        revert NonTransferable();
    }

    function safeTransferFrom(address, address, uint256, bytes calldata) external pure {
        revert NonTransferable();
    }

    function approve(address, uint256) external pure {
        revert NonTransferable();
    }

    function setApprovalForAll(address, bool) external pure {
        revert NonTransferable();
    }

    function _toString(uint256 value) private pure returns (string memory) {
        if (value == 0) {
            return "0";
        }
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            digits += 1;
            temp /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buffer[digits] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        return string(buffer);
    }
}
