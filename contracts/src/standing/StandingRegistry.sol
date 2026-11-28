// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC721 {
    function ownerOf(uint256 tokenId) external view returns (address);
    function balanceOf(address owner) external view returns (uint256);
}

contract StandingRegistry {
    enum Grade { AAA, AA, A, BBB, BB, B, CCC }

    struct Profile {
        uint256 agentId;
        bytes32 agentKey;
        bytes32 profileHash;
        uint64 registeredAt;
        uint64 updatedAt;
    }

    struct Report {
        bytes32 reportHash;
        uint16 score;
        Grade grade;
        uint8 confidence;
        uint64 issuedAt;
        uint64 expiresAt;
    }

    struct AnchorRecord {
        uint64 expiresAt;
        uint64 epoch;
    }

    uint256 public constant MAX_AGENTS_PER_PRINCIPAL = 1000;

    IERC721 public immutable agentIdContract;
    address public immutable attestor;

    uint256 public totalAgents;
    uint256 public totalReports;

    mapping(bytes32 => Profile) private _profiles;
    mapping(bytes32 => address) public principalOf;
    mapping(bytes32 => Report) private _reports;
    mapping(bytes32 => uint64) private _lastIssuedAt;
    mapping(bytes32 => uint64) private _reportEpoch;
    mapping(bytes32 => mapping(bytes32 => AnchorRecord)) private _anchoredRecords;
    mapping(bytes32 => bool) public hasRecordedCheck;
    mapping(address => uint256) public principalAgentCount;

    event AgentRegistered(address indexed principal, uint256 indexed agentId, bytes32 indexed agentKey, bytes32 profileHash, uint64 timestamp);
    event AgentUpdated(address indexed principal, uint256 indexed agentId, bytes32 indexed agentKey, bytes32 profileHash, uint64 timestamp);
    event ReportAnchored(bytes32 indexed agentKey, bytes32 reportHash, uint16 score, uint8 grade, uint8 confidence, uint64 issuedAt, uint64 expiresAt);
    event ReportRevoked(bytes32 indexed agentKey, bytes32 reportHash, uint64 timestamp);
    event ReportChecked(address indexed account, bytes32 indexed agentKey, bytes32 reportHash, uint64 timestamp);

    error NotAgentIdOwner();
    error AgentKeyTaken();
    error NotPrincipal();
    error NotAttestor();
    error InvalidInput();
    error AlreadyChecked();

    constructor(address agentIdAddress, address attestorAddress) {
        if (agentIdAddress == address(0) || attestorAddress == address(0)) revert InvalidInput();
        if (agentIdAddress.code.length == 0) revert InvalidInput();
        agentIdContract = IERC721(agentIdAddress);
        attestor = attestorAddress;
    }

    function registerAgent(uint256 agentId, bytes32 salt, bytes32 profileHash) external {
        if (!_holdsAgentId(msg.sender, agentId)) revert NotAgentIdOwner();
        if (salt == bytes32(0) || profileHash == bytes32(0)) revert InvalidInput();
        if (block.timestamp == 0 || block.timestamp > type(uint64).max) revert InvalidInput();
        if (principalAgentCount[msg.sender] >= MAX_AGENTS_PER_PRINCIPAL) revert InvalidInput();
        bytes32 agentKey = keccak256(abi.encodePacked(agentId, msg.sender, salt));
        if (principalOf[agentKey] != address(0)) revert AgentKeyTaken();
        uint64 now64 = uint64(block.timestamp);
        _profiles[agentKey] = Profile(agentId, agentKey, profileHash, now64, now64);
        principalOf[agentKey] = msg.sender;
        principalAgentCount[msg.sender] += 1;
        totalAgents += 1;
        emit AgentRegistered(msg.sender, agentId, agentKey, profileHash, now64);
    }

    function updateAgent(bytes32 agentKey, bytes32 profileHash) external {
        if (principalOf[agentKey] != msg.sender) revert NotPrincipal();
        if (profileHash == bytes32(0)) revert InvalidInput();
        if (block.timestamp == 0 || block.timestamp > type(uint64).max) revert InvalidInput();
        if (!_isActivePrincipal(agentKey)) revert NotAgentIdOwner();
        Profile storage p = _profiles[agentKey];
        if (p.profileHash == profileHash) revert InvalidInput();
        uint64 now64 = uint64(block.timestamp);
        p.profileHash = profileHash;
        p.updatedAt = now64;
        emit AgentUpdated(msg.sender, p.agentId, agentKey, profileHash, now64);
    }

    function anchorReport(
        bytes32 agentKey,
        bytes32 reportHash,
        uint16 score,
        uint8 grade,
        uint8 confidence,
        uint64 issuedAt,
        uint64 expiresAt
    ) external {
        if (msg.sender != attestor) revert NotAttestor();
        if (principalOf[agentKey] == address(0)) revert InvalidInput();
        if (!_isActivePrincipal(agentKey)) revert NotAgentIdOwner();
        if (reportHash == bytes32(0)) revert InvalidInput();
        if (score < 300 || score > 850) revert InvalidInput();
        if (grade > uint8(Grade.CCC)) revert InvalidInput();
        if (uint8(_gradeFor(score)) != grade) revert InvalidInput();
        if (confidence > 100) revert InvalidInput();
        if (block.timestamp == 0 || block.timestamp > type(uint64).max) revert InvalidInput();
        uint64 now64 = uint64(block.timestamp);
        if (issuedAt == 0 || issuedAt > now64) revert InvalidInput();
        if (_anchoredRecords[agentKey][reportHash].expiresAt != 0) revert InvalidInput();
        if (issuedAt <= _lastIssuedAt[agentKey]) revert InvalidInput();
        if (expiresAt <= now64) revert InvalidInput();
        if (expiresAt - issuedAt > 7 days) revert InvalidInput();
        _reports[agentKey] = Report(reportHash, score, Grade(grade), confidence, issuedAt, expiresAt);
        _lastIssuedAt[agentKey] = issuedAt;
        _anchoredRecords[agentKey][reportHash] = AnchorRecord(expiresAt, _reportEpoch[agentKey]);
        totalReports += 1;
        emit ReportAnchored(agentKey, reportHash, score, grade, confidence, issuedAt, expiresAt);
    }

    function revokeReport(bytes32 agentKey) external {
        if (msg.sender != attestor) revert NotAttestor();
        if (principalOf[agentKey] == address(0)) revert InvalidInput();
        if (block.timestamp == 0 || block.timestamp > type(uint64).max) revert InvalidInput();
        Report storage prev = _reports[agentKey];
        if (prev.issuedAt == 0) revert InvalidInput();
        bytes32 prevHash = prev.reportHash;
        _reportEpoch[agentKey] += 1;
        delete _reports[agentKey];
        emit ReportRevoked(agentKey, prevHash, uint64(block.timestamp));
    }

    function recordCheck(bytes32 agentKey, bytes32 reportHash) external {
        if (reportHash == bytes32(0)) revert InvalidInput();
        if (block.timestamp == 0 || block.timestamp > type(uint64).max) revert InvalidInput();
        AnchorRecord memory rec = _anchoredRecords[agentKey][reportHash];
        if (rec.expiresAt == 0 || rec.epoch != _reportEpoch[agentKey]) revert InvalidInput();
        uint64 now64 = uint64(block.timestamp);
        if (rec.expiresAt < now64) revert InvalidInput();
        if (!_isActivePrincipal(agentKey)) revert NotAgentIdOwner();
        if (!_hasAnyAgentId(msg.sender)) revert NotAgentIdOwner();
        if (msg.sender == principalOf[agentKey]) revert InvalidInput();
        bytes32 checkKey = keccak256(abi.encode(agentKey, reportHash, msg.sender));
        if (hasRecordedCheck[checkKey]) revert AlreadyChecked();
        hasRecordedCheck[checkKey] = true;
        emit ReportChecked(msg.sender, agentKey, reportHash, now64);
    }

    function getProfile(bytes32 agentKey) external view returns (Profile memory) {
        return _profiles[agentKey];
    }

    function getReport(bytes32 agentKey) external view returns (Report memory) {
        return _reports[agentKey];
    }

    function getFreshReport(bytes32 agentKey) external view returns (Report memory) {
        if (!isFresh(agentKey)) revert InvalidInput();
        return _reports[agentKey];
    }

    function isFresh(bytes32 agentKey) public view returns (bool) {
        Report memory r = _reports[agentKey];
        return r.issuedAt != 0 && r.expiresAt >= block.timestamp && _isActivePrincipal(agentKey);
    }

    function _isActivePrincipal(bytes32 agentKey) private view returns (bool) {
        address principal = principalOf[agentKey];
        if (principal == address(0)) return false;
        return _holdsAgentId(principal, _profiles[agentKey].agentId);
    }

    function _holdsAgentId(address account, uint256 agentId) private view returns (bool) {
        if (!_hasAnyAgentId(account)) return false;
        try agentIdContract.ownerOf(agentId) returns (address owner) {
            return owner == account;
        } catch {
            return false;
        }
    }

    function _hasAnyAgentId(address account) private view returns (bool) {
        if (account == address(0)) return false;
        try agentIdContract.balanceOf(account) returns (uint256 bal) {
            return bal > 0;
        } catch {
            return false;
        }
    }

    function _gradeFor(uint16 score) private pure returns (Grade) {
        if (score >= 800) return Grade.AAA;
        if (score >= 750) return Grade.AA;
        if (score >= 700) return Grade.A;
        if (score >= 650) return Grade.BBB;
        if (score >= 600) return Grade.BB;
        if (score >= 550) return Grade.B;
        return Grade.CCC;
    }
}
