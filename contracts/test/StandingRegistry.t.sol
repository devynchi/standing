// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {StandingRegistry} from "../src/standing/StandingRegistry.sol";
import {MockAgentId} from "../src/standing/MockAgentId.sol";

interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function prank(address msgSender) external;
    function warp(uint256 newTimestamp) external;
    function deal(address account, uint256 newBalance) external;
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory entries);
}

abstract contract StdInvariant {
    address[] private _targetedContracts;
    address[] private _targetedSenders;

    function targetContract(address newTargetedContract) internal {
        _targetedContracts.push(newTargetedContract);
    }

    function targetSender(address newTargetedSender) internal {
        _targetedSenders.push(newTargetedSender);
    }

    function targetContracts() public view returns (address[] memory) {
        return _targetedContracts;
    }

    function targetSenders() public view returns (address[] memory) {
        return _targetedSenders;
    }
}

contract StandingRegistryHandler {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes32 private constant AGENT_REGISTERED_TOPIC = keccak256("AgentRegistered(address,uint256,bytes32,bytes32,uint64)");
    bytes32 private constant AGENT_UPDATED_TOPIC = keccak256("AgentUpdated(address,uint256,bytes32,bytes32,uint64)");
    bytes32 private constant REPORT_ANCHORED_TOPIC = keccak256("ReportAnchored(bytes32,bytes32,uint16,uint8,uint8,uint64,uint64)");
    bytes32 private constant REPORT_REVOKED_TOPIC = keccak256("ReportRevoked(bytes32,bytes32,uint64)");
    bytes32 private constant REPORT_CHECKED_TOPIC = keccak256("ReportChecked(address,bytes32,bytes32,uint64)");

    StandingRegistry public immutable registry;
    MockAgentId public immutable mockAgentId;
    address public immutable attestor;
    address public immutable mockAdmin;

    address[] public principals;
    uint256[] public principalTokenIds;
    address[] public buyers;
    address[] public nonHolders;
    bytes32[] public registeredKeys;
    bytes32[] public unregisteredKeys;

    mapping(bytes32 => bool) public isRegisteredKey;
    mapping(bytes32 => address) public ghostPrincipalOf;
    mapping(bytes32 => uint256) public ghostAgentIdOf;
    mapping(bytes32 => bytes32) public ghostSaltOf;
    mapping(bytes32 => bytes32) public ghostProfileHashOf;
    mapping(bytes32 => uint64) public ghostRegisteredAtOf;
    mapping(bytes32 => uint64) public ghostUpdatedAtOf;
    mapping(bytes32 => uint64) public ghostReportAnchorTimestampOf;
    mapping(bytes32 => uint64) public ghostLastIssuedAtOf;
    mapping(bytes32 => uint64) public ghostReportEpochOf;
    mapping(bytes32 => bytes32) public ghostLastRevokedHashOf;
    mapping(bytes32 => bool) public ghostHasReport;
    mapping(bytes32 => bytes32) public ghostPrevReportHashOf;
    mapping(bytes32 => uint64) public ghostPrevReportExpiryOf;
    mapping(bytes32 => mapping(bytes32 => uint64)) public ghostAnchoredExpiry;
    mapping(bytes32 => mapping(bytes32 => uint64)) public ghostAnchoredEpoch;
    mapping(address => uint256) public ghostPrincipalEventCount;
    mapping(address => bool) public isBurnedBuyer;
    mapping(address => bool) public isBurnedPrincipal;

    bytes32 public lastCheckedKey;
    bytes32 public lastCheckedHash;
    address public lastCheckedBuyer;
    bool public hasLastCheck;

    uint256 public ghostRegisteredEventCount;
    uint256 public ghostUpdatedEventCount;
    uint256 public ghostUpdatedSuccessCount;
    uint256 public ghostAnchoredEventCount;
    uint256 public ghostRevokedEventCount;
    uint256 public ghostCheckedEventCount;
    uint256 public ghostValidCheckCount;
    uint256 public ghostUnexpectedRevertCount;
    uint256 public ghostPrincipalOverwriteCount;
    uint256 public ghostUnauthorizedAnchorCount;
    uint256 public ghostUnauthorizedRevokeCount;
    uint256 public ghostInvalidAnchorAcceptedCount;
    uint256 public ghostInvalidAnchorAtWriteCount;
    uint256 public ghostInvalidRevokeAcceptedCount;
    uint256 public ghostRevokedCheckSuccessCount;
    uint256 public ghostNonHolderRegisterSuccessCount;
    uint256 public ghostNonHolderCheckSuccessCount;
    uint256 public ghostBurnedBuyerCheckSuccessCount;
    uint256 public ghostBurnedPrincipalOpSuccessCount;
    uint256 public ghostSelfCheckSuccessCount;
    uint256 public ghostDuplicateCheckSuccessCount;
    uint256 public ghostInvalidCheckLogCount;
    uint256 public ghostExpiredCheckSuccessCount;
    uint256 public ghostWrongHashCheckSuccessCount;
    uint256 public ghostNonPrincipalUpdateSuccessCount;
    uint256 public ghostZeroOrNoOpSuccessCount;
    uint256 public ghostEthAcceptedCount;
    uint256 public ghostMockTransferSuccessCount;
    uint256 public ghostSaltNonce;

    constructor(
        StandingRegistry registryAddress,
        MockAgentId mockAgentIdAddress,
        address attestorAddress,
        address mockAdminAddress,
        address[] memory principalList,
        uint256[] memory tokenIdList,
        address[] memory buyerList,
        address[] memory nonHolderList
    ) {
        registry = registryAddress;
        mockAgentId = mockAgentIdAddress;
        attestor = attestorAddress;
        mockAdmin = mockAdminAddress;

        for (uint256 i = 0; i < principalList.length; i++) {
            principals.push(principalList[i]);
            principalTokenIds.push(tokenIdList[i]);
        }
        for (uint256 i = 0; i < buyerList.length; i++) {
            buyers.push(buyerList[i]);
        }
        for (uint256 i = 0; i < nonHolderList.length; i++) {
            nonHolders.push(nonHolderList[i]);
        }
        for (uint256 i = 0; i < 4; i++) {
            unregisteredKeys.push(keccak256(abi.encodePacked("unregistered", i)));
        }
    }

    function registerAgent(uint256 principalSeed, bytes32 saltSeed, bytes32 profileHashSeed) external {
        uint256 idx = principalSeed % principals.length;
        address principal = principals[idx];
        uint256 agentId = principalTokenIds[idx];
        if (isBurnedPrincipal[principal]) {
            ghostSaltNonce += 1;
            bytes32 burnedSalt = keccak256(abi.encodePacked(saltSeed, ghostSaltNonce));
            bytes32 burnedHash = keccak256(abi.encodePacked("burned", ghostSaltNonce));
            VM.prank(principal);
            try registry.registerAgent(agentId, burnedSalt, burnedHash) {
                ghostBurnedPrincipalOpSuccessCount += 1;
            } catch {}
            return;
        }
        if (registry.principalAgentCount(principal) >= registry.MAX_AGENTS_PER_PRINCIPAL()) return;

        ghostSaltNonce += 1;
        bytes32 salt = keccak256(abi.encodePacked(saltSeed, ghostSaltNonce));
        if (salt == bytes32(0)) {
            salt = bytes32(uint256(1));
        }
        bytes32 profileHash = profileHashSeed == bytes32(0) ? keccak256(abi.encodePacked("profile", ghostSaltNonce)) : profileHashSeed;
        bytes32 expectedKey = keccak256(abi.encodePacked(agentId, principal, salt));

        VM.recordLogs();
        VM.prank(principal);
        try registry.registerAgent(agentId, salt, profileHash) {
            Vm.Log[] memory logs = VM.getRecordedLogs();
            uint256 matched = 0;
            for (uint256 i = 0; i < logs.length; i++) {
                if (logs[i].emitter == address(registry) && logs[i].topics.length >= 4 && logs[i].topics[0] == AGENT_REGISTERED_TOPIC) {
                    address eventPrincipal = address(uint160(uint256(logs[i].topics[1])));
                    ghostPrincipalEventCount[eventPrincipal] += 1;
                    ghostRegisteredEventCount += 1;
                    matched += 1;
                }
            }
            if (matched != 1 || isRegisteredKey[expectedKey]) {
                ghostPrincipalOverwriteCount += 1;
            } else {
                isRegisteredKey[expectedKey] = true;
                registeredKeys.push(expectedKey);
                ghostPrincipalOf[expectedKey] = principal;
                ghostAgentIdOf[expectedKey] = agentId;
                ghostSaltOf[expectedKey] = salt;
                ghostProfileHashOf[expectedKey] = profileHash;
                ghostRegisteredAtOf[expectedKey] = uint64(block.timestamp);
                ghostUpdatedAtOf[expectedKey] = uint64(block.timestamp);
            }
        } catch {
            VM.getRecordedLogs();
            ghostUnexpectedRevertCount += 1;
        }
    }

    function attemptDuplicateRegister(uint256 keySeed, bytes32 profileHashSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        address principal = ghostPrincipalOf[key];
        uint256 agentId = ghostAgentIdOf[key];
        bytes32 salt = ghostSaltOf[key];
        bytes32 profileHash = profileHashSeed == bytes32(0) ? bytes32(uint256(7)) : profileHashSeed;

        VM.prank(principal);
        try registry.registerAgent(agentId, salt, profileHash) {
            ghostPrincipalOverwriteCount += 1;
        } catch {}
    }

    function attemptRegisterAsNonHolder(uint256 nonHolderSeed, uint256 tokenSeed, bytes32 salt, bytes32 profileHash) external {
        address caller = nonHolders[nonHolderSeed % nonHolders.length];
        uint256 agentId = principalTokenIds[tokenSeed % principalTokenIds.length];
        bytes32 safeSalt = salt == bytes32(0) ? bytes32(uint256(11)) : salt;
        bytes32 safeHash = profileHash == bytes32(0) ? bytes32(uint256(12)) : profileHash;

        VM.prank(caller);
        try registry.registerAgent(agentId, safeSalt, safeHash) {
            ghostNonHolderRegisterSuccessCount += 1;
        } catch {}
    }

    function attemptRegisterWithOtherPrincipalToken(uint256 callerSeed, uint256 targetSeed, bytes32 salt, bytes32 profileHash) external {
        uint256 callerIdx = callerSeed % principals.length;
        uint256 targetIdx = (callerIdx + 1 + (targetSeed % (principals.length - 1))) % principals.length;
        address caller = principals[callerIdx];
        uint256 otherTokenId = principalTokenIds[targetIdx];
        bytes32 safeSalt = salt == bytes32(0) ? bytes32(uint256(13)) : salt;
        bytes32 safeHash = profileHash == bytes32(0) ? bytes32(uint256(14)) : profileHash;

        VM.prank(caller);
        try registry.registerAgent(otherTokenId, safeSalt, safeHash) {
            ghostPrincipalOverwriteCount += 1;
        } catch {}
    }

    function updateAgent(uint256 keySeed, bytes32 newProfileHashSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        address principal = ghostPrincipalOf[key];
        bytes32 currentHash = ghostProfileHashOf[key];
        bytes32 newProfileHash = newProfileHashSeed == bytes32(0) || newProfileHashSeed == currentHash
            ? keccak256(abi.encodePacked("upd", block.timestamp, key, ghostUpdatedSuccessCount))
            : newProfileHashSeed;
        if (newProfileHash == currentHash) {
            newProfileHash = keccak256(abi.encodePacked(currentHash, uint256(1)));
        }

        if (isBurnedPrincipal[principal]) {
            VM.prank(principal);
            try registry.updateAgent(key, newProfileHash) {
                ghostBurnedPrincipalOpSuccessCount += 1;
            } catch {}
            return;
        }

        VM.recordLogs();
        VM.prank(principal);
        try registry.updateAgent(key, newProfileHash) {
            Vm.Log[] memory logs = VM.getRecordedLogs();
            uint256 matched = 0;
            for (uint256 i = 0; i < logs.length; i++) {
                if (logs[i].emitter == address(registry) && logs[i].topics.length >= 4 && logs[i].topics[0] == AGENT_UPDATED_TOPIC) {
                    ghostUpdatedEventCount += 1;
                    matched += 1;
                }
            }
            if (matched != 1) {
                ghostPrincipalOverwriteCount += 1;
            }
            ghostUpdatedSuccessCount += 1;
            ghostProfileHashOf[key] = newProfileHash;
            ghostUpdatedAtOf[key] = uint64(block.timestamp);
        } catch {
            VM.getRecordedLogs();
            ghostUnexpectedRevertCount += 1;
        }
    }

    function attemptUpdateAsNonPrincipal(uint256 keySeed, uint256 actorSeed, bytes32 profileHashSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        address owner = ghostPrincipalOf[key];
        address caller = _pickNonOwnerActor(owner, actorSeed);
        bytes32 safeHash = profileHashSeed == bytes32(0) ? bytes32(uint256(19)) : profileHashSeed;

        VM.prank(caller);
        try registry.updateAgent(key, safeHash) {
            ghostNonPrincipalUpdateSuccessCount += 1;
        } catch {}
    }

    function anchorReport(
        uint256 keySeed,
        bytes32 reportHashSeed,
        uint16 rawScore,
        uint8 rawConfidence,
        uint64 backdateSeed,
        uint64 ttlSeed
    ) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        StandingRegistry.Report memory prev = registry.getReport(key);
        bytes32 reportHash = keccak256(abi.encodePacked("rep", key, reportHashSeed, block.timestamp, ghostAnchoredEventCount));
        if (reportHash == bytes32(0) || ghostAnchoredExpiry[key][reportHash] != 0) {
            reportHash = keccak256(abi.encodePacked("rep-alt", key, ghostAnchoredEventCount + 1));
        }
        uint16 score = uint16(300 + (uint256(rawScore) % 551));
        uint8 grade = _gradeFor(score);
        uint8 confidence = uint8(uint256(rawConfidence) % 101);

        if (uint64(block.timestamp) <= ghostLastIssuedAtOf[key]) {
            VM.warp(uint256(ghostLastIssuedAtOf[key]) + 1);
        }
        (uint64 issuedAt, uint64 expiresAt) = _computeAnchorWindow(ghostLastIssuedAtOf[key], backdateSeed, ttlSeed);

        if (isBurnedPrincipal[ghostPrincipalOf[key]]) {
            VM.prank(attestor);
            try registry.anchorReport(key, reportHash, score, grade, confidence, issuedAt, expiresAt) {
                ghostBurnedPrincipalOpSuccessCount += 1;
            } catch {}
            return;
        }

        VM.recordLogs();
        VM.prank(attestor);
        try registry.anchorReport(key, reportHash, score, grade, confidence, issuedAt, expiresAt) {
            _recordAnchorSuccess(key, prev.reportHash, prev.expiresAt, reportHash, issuedAt, expiresAt);
        } catch {
            VM.getRecordedLogs();
            ghostUnexpectedRevertCount += 1;
        }
    }

    function _computeAnchorWindow(uint64 prevIssued, uint64 backdateSeed, uint64 ttlSeed) private view returns (uint64 issuedAt, uint64 expiresAt) {
        uint64 now64 = uint64(block.timestamp);
        uint64 minIssued = prevIssued + 1;
        uint64 maxBackdate = now64 > minIssued ? now64 - minIssued : 0;
        if (maxBackdate > 1 days) {
            maxBackdate = 1 days;
        }
        uint64 backdate = maxBackdate == 0 ? 0 : backdateSeed % (maxBackdate + 1);
        issuedAt = now64 - backdate;
        if (issuedAt < minIssued) {
            issuedAt = minIssued;
        }
        uint64 maxForward = uint64(7 days) - (now64 - issuedAt);
        if (maxForward < 1) {
            issuedAt = now64;
            maxForward = uint64(7 days);
        }
        expiresAt = now64 + 1 + (ttlSeed % maxForward);
    }

    function _recordAnchorSuccess(
        bytes32 key,
        bytes32 prevHash,
        uint64 prevExpiry,
        bytes32 reportHash,
        uint64 issuedAt,
        uint64 expiresAt
    ) private {
        Vm.Log[] memory logs = VM.getRecordedLogs();
        uint256 matched = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(registry) && logs[i].topics.length >= 2 && logs[i].topics[0] == REPORT_ANCHORED_TOPIC) {
                ghostAnchoredEventCount += 1;
                matched += 1;
            }
        }
        if (matched != 1) {
            ghostInvalidAnchorAtWriteCount += 1;
        }
        if (prevHash != bytes32(0) && ghostAnchoredExpiry[key][prevHash] != 0 && ghostAnchoredEpoch[key][prevHash] == ghostReportEpochOf[key]) {
            ghostPrevReportHashOf[key] = prevHash;
            ghostPrevReportExpiryOf[key] = prevExpiry;
        }
        uint64 now64 = uint64(block.timestamp);
        ghostReportAnchorTimestampOf[key] = now64;
        ghostLastIssuedAtOf[key] = issuedAt;
        ghostHasReport[key] = true;
        ghostAnchoredExpiry[key][reportHash] = expiresAt;
        ghostAnchoredEpoch[key][reportHash] = ghostReportEpochOf[key];
        if (issuedAt == 0 || issuedAt > now64 || expiresAt <= now64 || expiresAt - issuedAt > 7 days) {
            ghostInvalidAnchorAtWriteCount += 1;
        }
    }

    function revokeReport(uint256 keySeed, uint256 buyerSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        StandingRegistry.Report memory prev = registry.getReport(key);
        if (prev.issuedAt == 0) {
            VM.prank(attestor);
            try registry.revokeReport(key) {
                ghostInvalidRevokeAcceptedCount += 1;
            } catch {}
            return;
        }

        bytes32 supersededHash = ghostPrevReportHashOf[key];

        VM.recordLogs();
        VM.prank(attestor);
        try registry.revokeReport(key) {
            Vm.Log[] memory logs = VM.getRecordedLogs();
            uint256 matched = 0;
            for (uint256 i = 0; i < logs.length; i++) {
                if (logs[i].emitter == address(registry) && logs[i].topics.length >= 2 && logs[i].topics[0] == REPORT_REVOKED_TOPIC) {
                    ghostRevokedEventCount += 1;
                    matched += 1;
                }
            }
            if (matched != 1) {
                ghostInvalidRevokeAcceptedCount += 1;
            }
            ghostReportEpochOf[key] += 1;
            ghostHasReport[key] = false;
            ghostLastRevokedHashOf[key] = prev.reportHash;
            ghostPrevReportHashOf[key] = bytes32(0);
            ghostPrevReportExpiryOf[key] = 0;
            if (registry.isFresh(key)) {
                ghostInvalidRevokeAcceptedCount += 1;
            }
            try registry.getFreshReport(key) {
                ghostInvalidRevokeAcceptedCount += 1;
            } catch {}
            address buyer = buyers[buyerSeed % buyers.length];
            VM.prank(buyer);
            try registry.recordCheck(key, prev.reportHash) {
                ghostRevokedCheckSuccessCount += 1;
            } catch {}
            if (supersededHash != bytes32(0)) {
                VM.prank(buyer);
                try registry.recordCheck(key, supersededHash) {
                    ghostRevokedCheckSuccessCount += 1;
                } catch {}
            }
        } catch {
            VM.getRecordedLogs();
            ghostUnexpectedRevertCount += 1;
        }
    }

    function attemptRevokeAsNonAttestor(uint256 keySeed, uint256 actorSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        address caller = _pickNonAttestorActor(actorSeed);

        VM.prank(caller);
        try registry.revokeReport(key) {
            ghostUnauthorizedRevokeCount += 1;
        } catch {}
    }

    function attemptAnchorAsNonAttestor(
        uint256 keySeed,
        uint256 actorSeed,
        bytes32 reportHashSeed,
        uint16 rawScore,
        uint8 rawConfidence
    ) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        address caller = _pickNonAttestorActor(actorSeed);
        bytes32 reportHash = reportHashSeed == bytes32(0) ? bytes32(uint256(21)) : reportHashSeed;
        uint16 score = uint16(300 + (uint256(rawScore) % 551));
        uint8 grade = _gradeFor(score);
        uint8 confidence = uint8(uint256(rawConfidence) % 101);
        uint64 now64 = uint64(block.timestamp);

        VM.prank(caller);
        try registry.anchorReport(key, reportHash, score, grade, confidence, now64, now64 + 1 days) {
            ghostUnauthorizedAnchorCount += 1;
        } catch {}
    }

    function attemptAnchorInvalidReport(uint256 keySeed, uint8 modeSeed) external {
        uint8 mode = modeSeed % 28;
        uint64 now64 = uint64(block.timestamp);
        bytes32 key = registeredKeys.length > 0 ? registeredKeys[keySeed % registeredKeys.length] : unregisteredKeys[0];
        uint64 lastIssued = ghostLastIssuedAtOf[key];
        bytes32 reportHash = keccak256(abi.encodePacked("bad", mode, now64, ghostAnchoredEventCount));
        uint16 score = 760;
        uint8 grade = uint8(StandingRegistry.Grade.AA);
        uint8 confidence = 80;
        uint64 issuedAt = now64;
        uint64 expiresAt = now64 + 1 days;

        if (mode == 0) {
            key = unregisteredKeys[keySeed % unregisteredKeys.length];
        } else if (mode == 1) {
            reportHash = bytes32(0);
        } else if (mode == 2) {
            score = 299;
            grade = uint8(StandingRegistry.Grade.CCC);
        } else if (mode == 3) {
            score = 851;
            grade = uint8(StandingRegistry.Grade.AAA);
        } else if (mode == 4) {
            grade = 7;
        } else if (mode == 5) {
            confidence = 101;
        } else if (mode == 6) {
            issuedAt = 0;
        } else if (mode == 7) {
            issuedAt = now64 + 1;
            expiresAt = now64 + 2 days;
        } else if (mode == 8) {
            expiresAt = now64;
        } else if (mode == 9) {
            expiresAt = issuedAt + uint64(7 days) + 1;
        } else if (mode == 10) {
            if (lastIssued == 0) return;
            issuedAt = lastIssued;
        } else if (mode == 11) {
            if (lastIssued <= 1) return;
            issuedAt = lastIssued - 1;
        } else if (mode == 12) {
            bytes32 currentHash = registry.getReport(key).reportHash;
            if (currentHash == bytes32(0)) return;
            reportHash = currentHash;
            (issuedAt, expiresAt) = _advancePastIssued(lastIssued);
        } else if (mode == 13) {
            bytes32 prevHash = ghostPrevReportHashOf[key];
            if (prevHash == bytes32(0)) return;
            reportHash = prevHash;
            (issuedAt, expiresAt) = _advancePastIssued(lastIssued);
        } else if (mode == 14) {
            bytes32 revokedHash = ghostLastRevokedHashOf[key];
            if (revokedHash == bytes32(0)) return;
            reportHash = revokedHash;
            (issuedAt, expiresAt) = _advancePastIssued(lastIssued);
        } else if (mode == 15) {
            if (ghostHasReport[key] || lastIssued == 0) return;
            issuedAt = lastIssued;
            expiresAt = now64 + 1 days;
        } else {
            (score, grade) = _mismatchedBoundaryPair(mode - 16);
        }

        VM.prank(attestor);
        try registry.anchorReport(key, reportHash, score, grade, confidence, issuedAt, expiresAt) {
            ghostInvalidAnchorAcceptedCount += 1;
        } catch {}
    }

    function _advancePastIssued(uint64 lastIssued) private returns (uint64 issuedAt, uint64 expiresAt) {
        if (uint64(block.timestamp) <= lastIssued) {
            VM.warp(uint256(lastIssued) + 1);
        }
        issuedAt = uint64(block.timestamp);
        expiresAt = issuedAt + 1 days;
    }

    function _mismatchedBoundaryPair(uint8 idx) private pure returns (uint16, uint8) {
        if (idx == 0) return (549, uint8(StandingRegistry.Grade.B));
        if (idx == 1) return (550, uint8(StandingRegistry.Grade.CCC));
        if (idx == 2) return (599, uint8(StandingRegistry.Grade.BB));
        if (idx == 3) return (600, uint8(StandingRegistry.Grade.B));
        if (idx == 4) return (649, uint8(StandingRegistry.Grade.BBB));
        if (idx == 5) return (650, uint8(StandingRegistry.Grade.BB));
        if (idx == 6) return (699, uint8(StandingRegistry.Grade.A));
        if (idx == 7) return (700, uint8(StandingRegistry.Grade.BBB));
        if (idx == 8) return (749, uint8(StandingRegistry.Grade.AA));
        if (idx == 9) return (750, uint8(StandingRegistry.Grade.A));
        if (idx == 10) return (799, uint8(StandingRegistry.Grade.AAA));
        return (800, uint8(StandingRegistry.Grade.AA));
    }

    function recordCheck(uint256 keySeed, uint256 buyerSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        StandingRegistry.Report memory r = registry.getReport(key);
        if (r.issuedAt == 0) return;

        address buyer = buyers[buyerSeed % buyers.length];
        if (buyer == registry.principalOf(key)) return;

        bool buyerBurned = isBurnedBuyer[buyer];
        bool principalBurned = isBurnedPrincipal[ghostPrincipalOf[key]];
        bool alreadyChecked = registry.hasRecordedCheck(keccak256(abi.encode(key, r.reportHash, buyer)));
        bool expectedFresh = r.expiresAt >= block.timestamp;

        VM.recordLogs();
        VM.prank(buyer);
        try registry.recordCheck(key, r.reportHash) {
            if (buyerBurned) {
                ghostBurnedBuyerCheckSuccessCount += 1;
            }
            if (principalBurned) {
                ghostBurnedPrincipalOpSuccessCount += 1;
            }
            if (alreadyChecked) {
                ghostDuplicateCheckSuccessCount += 1;
            }
            if (!expectedFresh) {
                ghostExpiredCheckSuccessCount += 1;
            }
            _recordCheckLogs(key, r.reportHash, buyer);
        } catch {
            VM.getRecordedLogs();
            if (!buyerBurned && !principalBurned && !alreadyChecked && expectedFresh) {
                ghostUnexpectedRevertCount += 1;
            }
        }
    }

    function recordCheckOnPreviousReport(uint256 keySeed, uint256 buyerSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        bytes32 prevHash = ghostPrevReportHashOf[key];
        uint64 prevExpiry = ghostPrevReportExpiryOf[key];
        if (prevHash == bytes32(0) || ghostAnchoredExpiry[key][prevHash] == 0) return;

        address buyer = buyers[buyerSeed % buyers.length];
        if (buyer == registry.principalOf(key)) return;

        bool buyerBurned = isBurnedBuyer[buyer];
        bool principalBurned = isBurnedPrincipal[ghostPrincipalOf[key]];
        bool alreadyChecked = registry.hasRecordedCheck(keccak256(abi.encode(key, prevHash, buyer)));
        bool expectedFresh = prevExpiry >= block.timestamp;

        VM.recordLogs();
        VM.prank(buyer);
        try registry.recordCheck(key, prevHash) {
            if (buyerBurned) {
                ghostBurnedBuyerCheckSuccessCount += 1;
            }
            if (principalBurned) {
                ghostBurnedPrincipalOpSuccessCount += 1;
            }
            if (alreadyChecked) {
                ghostDuplicateCheckSuccessCount += 1;
            }
            if (!expectedFresh) {
                ghostExpiredCheckSuccessCount += 1;
            }
            _recordCheckLogs(key, prevHash, buyer);
        } catch {
            VM.getRecordedLogs();
            if (!buyerBurned && !principalBurned && !alreadyChecked && expectedFresh) {
                ghostUnexpectedRevertCount += 1;
            }
        }
    }

    function _recordCheckLogs(bytes32 key, bytes32 reportHash, address buyer) private {
        Vm.Log[] memory logs = VM.getRecordedLogs();
        uint256 matched = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(registry) && logs[i].topics.length >= 3 && logs[i].topics[0] == REPORT_CHECKED_TOPIC) {
                address account = address(uint160(uint256(logs[i].topics[1])));
                bytes32 loggedKey = logs[i].topics[2];
                if (account == registry.principalOf(loggedKey) || mockAgentId.balanceOf(account) == 0) {
                    ghostInvalidCheckLogCount += 1;
                }
                ghostCheckedEventCount += 1;
                matched += 1;
            }
        }
        if (matched != 1) {
            ghostInvalidCheckLogCount += 1;
        }
        ghostValidCheckCount += 1;
        lastCheckedKey = key;
        lastCheckedHash = reportHash;
        lastCheckedBuyer = buyer;
        hasLastCheck = true;
    }

    function attemptDuplicateCheck() external {
        if (!hasLastCheck) return;
        VM.prank(lastCheckedBuyer);
        try registry.recordCheck(lastCheckedKey, lastCheckedHash) {
            ghostDuplicateCheckSuccessCount += 1;
        } catch {}
    }

    function attemptSelfCheck(uint256 keySeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        StandingRegistry.Report memory r = registry.getReport(key);
        if (r.issuedAt == 0) return;
        address principal = registry.principalOf(key);

        VM.prank(principal);
        try registry.recordCheck(key, r.reportHash) {
            ghostSelfCheckSuccessCount += 1;
        } catch {}
    }

    function attemptCheckAsNonHolder(uint256 keySeed, uint256 nonHolderSeed) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        StandingRegistry.Report memory r = registry.getReport(key);
        if (r.issuedAt == 0) return;
        address caller = nonHolders[nonHolderSeed % nonHolders.length];

        VM.prank(caller);
        try registry.recordCheck(key, r.reportHash) {
            ghostNonHolderCheckSuccessCount += 1;
        } catch {}
    }

    function attemptCheckWrongHash(uint256 keySeed, uint256 buyerSeed, bytes32 wrongHash) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        bytes32 badHash = wrongHash;
        if (ghostAnchoredExpiry[key][badHash] != 0) {
            badHash = keccak256(abi.encodePacked(wrongHash, uint256(1)));
        }
        if (ghostAnchoredExpiry[key][badHash] != 0) return;
        address buyer = buyers[buyerSeed % buyers.length];

        VM.prank(buyer);
        try registry.recordCheck(key, badHash) {
            ghostWrongHashCheckSuccessCount += 1;
        } catch {}
    }

    function attemptZeroInputsAndNoOp(uint256 seed, uint8 modeSeed) external {
        uint8 mode = modeSeed % 5;
        uint256 idx = seed % principals.length;
        address principal = principals[idx];
        uint256 agentId = principalTokenIds[idx];

        if (mode == 0) {
            VM.prank(principal);
            try registry.registerAgent(agentId, bytes32(0), bytes32(uint256(1))) {
                ghostZeroOrNoOpSuccessCount += 1;
            } catch {}
        } else if (mode == 1) {
            VM.prank(principal);
            try registry.registerAgent(agentId, bytes32(uint256(99)), bytes32(0)) {
                ghostZeroOrNoOpSuccessCount += 1;
            } catch {}
        } else if (mode == 2) {
            if (registeredKeys.length == 0) return;
            bytes32 key = registeredKeys[seed % registeredKeys.length];
            VM.prank(ghostPrincipalOf[key]);
            try registry.updateAgent(key, bytes32(0)) {
                ghostZeroOrNoOpSuccessCount += 1;
            } catch {}
        } else if (mode == 3) {
            if (registeredKeys.length == 0) return;
            bytes32 key = registeredKeys[seed % registeredKeys.length];
            VM.prank(ghostPrincipalOf[key]);
            try registry.updateAgent(key, ghostProfileHashOf[key]) {
                ghostZeroOrNoOpSuccessCount += 1;
            } catch {}
        } else {
            if (registeredKeys.length == 0) return;
            bytes32 key = registeredKeys[seed % registeredKeys.length];
            address buyer = buyers[seed % buyers.length];
            VM.prank(buyer);
            try registry.recordCheck(key, bytes32(0)) {
                ghostZeroOrNoOpSuccessCount += 1;
            } catch {}
        }
    }

    function warpTime(uint32 deltaSeed) external {
        uint256 delta = 1 + (uint256(deltaSeed) % (3 days));
        VM.warp(block.timestamp + delta);
    }

    function warpToReportExpiry(uint256 keySeed, bool pastExpiry) external {
        if (registeredKeys.length == 0) return;
        bytes32 key = registeredKeys[keySeed % registeredKeys.length];
        StandingRegistry.Report memory r = registry.getReport(key);
        if (r.issuedAt == 0) return;
        uint256 target = pastExpiry ? uint256(r.expiresAt) + 1 : uint256(r.expiresAt);
        if (target > block.timestamp) {
            VM.warp(target);
        }
    }

    function attemptSendEth(uint256 amountSeed) external {
        uint256 amount = 1 + (amountSeed % 1 ether);
        VM.deal(address(this), amount);
        (bool ok,) = address(registry).call{value: amount}("");
        if (ok) {
            ghostEthAcceptedCount += 1;
        }
    }

    function attemptMockTransfer(uint256 principalSeed, uint256 toSeed, uint8 opSeed) external {
        uint256 idx = principalSeed % principals.length;
        address from = principals[idx];
        uint256 tokenId = principalTokenIds[idx];
        address to = nonHolders[toSeed % nonHolders.length];
        uint8 op = opSeed % 5;

        VM.prank(from);
        if (op == 0) {
            try mockAgentId.transferFrom(from, to, tokenId) {
                ghostMockTransferSuccessCount += 1;
            } catch {}
        } else if (op == 1) {
            try mockAgentId.safeTransferFrom(from, to, tokenId) {
                ghostMockTransferSuccessCount += 1;
            } catch {}
        } else if (op == 2) {
            try mockAgentId.safeTransferFrom(from, to, tokenId, "") {
                ghostMockTransferSuccessCount += 1;
            } catch {}
        } else if (op == 3) {
            try mockAgentId.approve(to, tokenId) {
                ghostMockTransferSuccessCount += 1;
            } catch {}
        } else {
            try mockAgentId.setApprovalForAll(to, true) {
                ghostMockTransferSuccessCount += 1;
            } catch {}
        }
    }

    function toggleBuyerToken(uint256 buyerSeed) external {
        uint256 idx = buyerSeed % buyers.length;
        address buyer = buyers[idx];
        uint256 tokenId = 10_000 + idx;
        VM.prank(mockAdmin);
        if (isBurnedBuyer[buyer]) {
            mockAgentId.mint(buyer, tokenId);
            isBurnedBuyer[buyer] = false;
        } else {
            mockAgentId.burn(tokenId);
            isBurnedBuyer[buyer] = true;
        }
    }

    function togglePrincipalToken(uint256 principalSeed) external {
        uint256 idx = principalSeed % principals.length;
        address principal = principals[idx];
        uint256 tokenId = principalTokenIds[idx];
        VM.prank(mockAdmin);
        if (isBurnedPrincipal[principal]) {
            mockAgentId.mint(principal, tokenId);
            isBurnedPrincipal[principal] = false;
        } else {
            mockAgentId.burn(tokenId);
            isBurnedPrincipal[principal] = true;
        }
    }

    function registeredKeyCount() external view returns (uint256) {
        return registeredKeys.length;
    }

    function unregisteredKeyCount() external view returns (uint256) {
        return unregisteredKeys.length;
    }

    function principalCount() external view returns (uint256) {
        return principals.length;
    }

    function buyerCount() external view returns (uint256) {
        return buyers.length;
    }

    function nonHolderCount() external view returns (uint256) {
        return nonHolders.length;
    }

    function _pickNonOwnerActor(address owner, uint256 seed) private view returns (address) {
        uint256 poolSize = principals.length + buyers.length + nonHolders.length + 1;
        uint256 pick = seed % poolSize;
        address candidate;
        if (pick < principals.length) {
            candidate = principals[pick];
        } else if (pick < principals.length + buyers.length) {
            candidate = buyers[pick - principals.length];
        } else if (pick < principals.length + buyers.length + nonHolders.length) {
            candidate = nonHolders[pick - principals.length - buyers.length];
        } else {
            candidate = attestor;
        }
        if (candidate == owner) {
            candidate = nonHolders[0];
        }
        return candidate;
    }

    function _pickNonAttestorActor(uint256 seed) private view returns (address) {
        uint256 poolSize = principals.length + buyers.length + nonHolders.length;
        uint256 pick = seed % poolSize;
        if (pick < principals.length) {
            return principals[pick];
        }
        if (pick < principals.length + buyers.length) {
            return buyers[pick - principals.length];
        }
        return nonHolders[pick - principals.length - buyers.length];
    }

    function _gradeFor(uint16 score) private pure returns (uint8) {
        if (score >= 800) return uint8(StandingRegistry.Grade.AAA);
        if (score >= 750) return uint8(StandingRegistry.Grade.AA);
        if (score >= 700) return uint8(StandingRegistry.Grade.A);
        if (score >= 650) return uint8(StandingRegistry.Grade.BBB);
        if (score >= 600) return uint8(StandingRegistry.Grade.BB);
        if (score >= 550) return uint8(StandingRegistry.Grade.B);
        return uint8(StandingRegistry.Grade.CCC);
    }
}

contract StandingRegistryTest is StdInvariant {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    StandingRegistry private registry;
    MockAgentId private mockAgentId;
    StandingRegistryHandler private handler;
    address private attestor;

    error AssertionFailed();

    function setUp() public {
        VM.warp(1_700_000_000);
        attestor = address(0xA77E5701);
        mockAgentId = new MockAgentId();
        registry = new StandingRegistry(address(mockAgentId), attestor);

        address[] memory principalList = new address[](5);
        uint256[] memory tokenIdList = new uint256[](5);
        for (uint256 i = 0; i < 5; i++) {
            principalList[i] = address(uint160(0x1001 + i));
            tokenIdList[i] = i == 0 ? 0 : 100 + i;
            mockAgentId.mint(principalList[i], tokenIdList[i]);
        }
        mockAgentId.mint(principalList[4], 204);

        address[] memory buyerList = new address[](4);
        for (uint256 i = 0; i < 4; i++) {
            buyerList[i] = address(uint160(0x2001 + i));
            mockAgentId.mint(buyerList[i], 10_000 + i);
        }

        address[] memory nonHolderList = new address[](3);
        for (uint256 i = 0; i < 3; i++) {
            nonHolderList[i] = address(uint160(0x3001 + i));
        }

        handler = new StandingRegistryHandler(
            registry,
            mockAgentId,
            attestor,
            address(this),
            principalList,
            tokenIdList,
            buyerList,
            nonHolderList
        );

        targetContract(address(handler));
        targetSender(address(0x9001));
        targetSender(address(0x9002));
    }

    function invariant_1_totalAgentsMatchesRegisteredEvents() public view {
        _assertEq(registry.totalAgents(), handler.ghostRegisteredEventCount());
        _assertEq(registry.totalAgents(), handler.registeredKeyCount());
    }

    function invariant_2_profileMapsBackToPrincipalAndAgentId() public view {
        uint256 count = handler.registeredKeyCount();
        for (uint256 i = 0; i < count; i++) {
            bytes32 key = handler.registeredKeys(i);
            StandingRegistry.Profile memory p = registry.getProfile(key);
            address principal = registry.principalOf(key);
            address expectedPrincipal = handler.ghostPrincipalOf(key);
            uint256 expectedAgentId = handler.ghostAgentIdOf(key);
            bytes32 expectedSalt = handler.ghostSaltOf(key);

            _assertTrue(principal != address(0));
            _assertEq(principal, expectedPrincipal);
            _assertEq(p.agentKey, key);
            _assertEq(p.agentId, expectedAgentId);
            _assertEq(keccak256(abi.encodePacked(p.agentId, principal, expectedSalt)), key);
            _assertEq(p.profileHash, handler.ghostProfileHashOf(key));
            _assertTrue(p.profileHash != bytes32(0));
            _assertEq(uint256(p.registeredAt), uint256(handler.ghostRegisteredAtOf(key)));
            _assertEq(uint256(p.updatedAt), uint256(handler.ghostUpdatedAtOf(key)));
            _assertTrue(p.registeredAt > 0 && p.updatedAt >= p.registeredAt);
        }
    }

    function invariant_3_noTwoPrincipalsShareAgentKey() public view {
        _assertEq(handler.ghostPrincipalOverwriteCount(), 0);
        uint256 count = handler.registeredKeyCount();
        for (uint256 i = 0; i < count; i++) {
            bytes32 keyI = handler.registeredKeys(i);
            _assertEq(registry.principalOf(keyI), handler.ghostPrincipalOf(keyI));
            for (uint256 j = i + 1; j < count; j++) {
                _assertTrue(keyI != handler.registeredKeys(j));
            }
        }
    }

    function invariant_4_principalAgentCountMatchesEvents() public view {
        uint256 principalLen = handler.principalCount();
        uint256 sumCount = 0;
        for (uint256 i = 0; i < principalLen; i++) {
            address principal = handler.principals(i);
            uint256 onchainCount = registry.principalAgentCount(principal);
            _assertEq(onchainCount, handler.ghostPrincipalEventCount(principal));
            _assertTrue(onchainCount <= registry.MAX_AGENTS_PER_PRINCIPAL());
            sumCount += onchainCount;
        }
        _assertEq(sumCount, registry.totalAgents());

        uint256 nonHolderLen = handler.nonHolderCount();
        for (uint256 i = 0; i < nonHolderLen; i++) {
            _assertEq(registry.principalAgentCount(handler.nonHolders(i)), 0);
        }
    }

    function invariant_5_onlyAttestorCanAnchorOrRevoke() public view {
        _assertEq(registry.attestor(), attestor);
        _assertEq(handler.ghostUnauthorizedAnchorCount(), 0);
        _assertEq(handler.ghostUnauthorizedRevokeCount(), 0);
        _assertEq(registry.totalReports(), handler.ghostAnchoredEventCount());
    }

    function invariant_6_anchoredReportsValid() public view {
        _assertEq(handler.ghostInvalidAnchorAcceptedCount(), 0);
        _assertEq(handler.ghostInvalidAnchorAtWriteCount(), 0);
        _assertEq(handler.ghostInvalidRevokeAcceptedCount(), 0);
        uint256 count = handler.registeredKeyCount();
        for (uint256 i = 0; i < count; i++) {
            bytes32 key = handler.registeredKeys(i);
            StandingRegistry.Report memory r = registry.getReport(key);
            if (!handler.ghostHasReport(key)) {
                _assertEq(uint256(r.issuedAt), 0);
                _assertEq(r.reportHash, bytes32(0));
                continue;
            }
            _assertTrue(r.reportHash != bytes32(0));
            _assertTrue(r.score >= 300 && r.score <= 850);
            _assertTrue(uint8(r.grade) <= uint8(StandingRegistry.Grade.CCC));
            _assertEq(uint256(uint8(r.grade)), uint256(_expectedGrade(r.score)));
            _assertTrue(r.confidence <= 100);
            _assertTrue(r.issuedAt > 0 && r.issuedAt <= block.timestamp);
            _assertTrue(r.expiresAt > r.issuedAt);
            _assertTrue(r.expiresAt > handler.ghostReportAnchorTimestampOf(key));
            _assertTrue(r.expiresAt - r.issuedAt <= 7 days);
        }
    }

    function invariant_7_zeroBalance() public view {
        _assertEq(address(registry).balance, 0);
        _assertEq(handler.ghostEthAcceptedCount(), 0);
    }

    function invariant_8_isFreshAndGetFreshReportFailClosed() public view {
        uint256 regCount = handler.registeredKeyCount();
        for (uint256 i = 0; i < regCount; i++) {
            bytes32 key = handler.registeredKeys(i);
            StandingRegistry.Report memory r = registry.getReport(key);
            bool principalActive = !handler.isBurnedPrincipal(handler.ghostPrincipalOf(key));
            bool expected = r.issuedAt != 0 && r.expiresAt >= block.timestamp && principalActive;
            _assertEq(registry.isFresh(key), expected);
            if (expected) {
                StandingRegistry.Report memory fresh = registry.getFreshReport(key);
                _assertEq(fresh.reportHash, r.reportHash);
                _assertEq(uint256(fresh.score), uint256(r.score));
            } else {
                try registry.getFreshReport(key) {
                    revert AssertionFailed();
                } catch {}
            }
        }

        uint256 unregCount = handler.unregisteredKeyCount();
        for (uint256 i = 0; i < unregCount; i++) {
            bytes32 key = handler.unregisteredKeys(i);
            _assertEq(registry.isFresh(key), false);
            try registry.getFreshReport(key) {
                revert AssertionFailed();
            } catch {}
        }
    }

    function invariant_9_nonHolderCannotRegisterOrCheck() public view {
        _assertEq(handler.ghostNonHolderRegisterSuccessCount(), 0);
        _assertEq(handler.ghostNonHolderCheckSuccessCount(), 0);
        _assertEq(handler.ghostBurnedBuyerCheckSuccessCount(), 0);
        _assertEq(handler.ghostBurnedPrincipalOpSuccessCount(), 0);
        uint256 nonHolderLen = handler.nonHolderCount();
        for (uint256 i = 0; i < nonHolderLen; i++) {
            address nonHolder = handler.nonHolders(i);
            _assertEq(mockAgentId.balanceOf(nonHolder), 0);
            _assertEq(registry.principalAgentCount(nonHolder), 0);
        }
    }

    function invariant_10_principalCannotSelfCheck() public view {
        _assertEq(handler.ghostSelfCheckSuccessCount(), 0);
        _assertEq(handler.ghostDuplicateCheckSuccessCount(), 0);
        _assertEq(handler.ghostInvalidCheckLogCount(), 0);
    }

    function invariant_11_mockAgentIdEnumeration() public view {
        uint256 expectedSupply = 0;
        uint256 pLen = handler.principalCount();
        for (uint256 i = 0; i < pLen; i++) {
            address holder = handler.principals(i);
            uint256 bal = mockAgentId.balanceOf(holder);
            expectedSupply += bal;
            for (uint256 j = 0; j < bal; j++) {
                uint256 tid = mockAgentId.tokenOfOwnerByIndex(holder, j);
                _assertEq(mockAgentId.ownerOf(tid), holder);
                _assertTrue(bytes(mockAgentId.tokenURI(tid)).length > 0);
            }
        }
        uint256 bLen = handler.buyerCount();
        for (uint256 i = 0; i < bLen; i++) {
            address buyer = handler.buyers(i);
            uint256 bal = mockAgentId.balanceOf(buyer);
            expectedSupply += bal;
            for (uint256 j = 0; j < bal; j++) {
                uint256 tid = mockAgentId.tokenOfOwnerByIndex(buyer, j);
                _assertEq(mockAgentId.ownerOf(tid), buyer);
            }
        }
        uint256 total = mockAgentId.totalSupply();
        _assertEq(total, expectedSupply);
        for (uint256 i = 0; i < total; i++) {
            uint256 tid = mockAgentId.tokenByIndex(i);
            _assertTrue(mockAgentId.ownerOf(tid) != address(0));
            for (uint256 j = i + 1; j < total; j++) {
                _assertTrue(tid != mockAgentId.tokenByIndex(j));
            }
        }
        _assertEq(mockAgentId.supportsInterface(0x780e9d63), true);
        _assertEq(mockAgentId.supportsInterface(0x5b5e139f), true);
    }

    function invariant_ghostAccountingAndGuards() public view {
        _assertEq(handler.ghostUnexpectedRevertCount(), 0);
        _assertEq(handler.ghostUpdatedEventCount(), handler.ghostUpdatedSuccessCount());
        _assertEq(handler.ghostCheckedEventCount(), handler.ghostValidCheckCount());
        _assertEq(handler.ghostRevokedCheckSuccessCount(), 0);
        _assertEq(handler.ghostExpiredCheckSuccessCount(), 0);
        _assertEq(handler.ghostWrongHashCheckSuccessCount(), 0);
        _assertEq(handler.ghostNonPrincipalUpdateSuccessCount(), 0);
        _assertEq(handler.ghostZeroOrNoOpSuccessCount(), 0);
        _assertEq(handler.ghostMockTransferSuccessCount(), 0);
    }

    function _expectedGrade(uint16 score) private pure returns (uint8) {
        if (score >= 800) return uint8(StandingRegistry.Grade.AAA);
        if (score >= 750) return uint8(StandingRegistry.Grade.AA);
        if (score >= 700) return uint8(StandingRegistry.Grade.A);
        if (score >= 650) return uint8(StandingRegistry.Grade.BBB);
        if (score >= 600) return uint8(StandingRegistry.Grade.BB);
        if (score >= 550) return uint8(StandingRegistry.Grade.B);
        return uint8(StandingRegistry.Grade.CCC);
    }

    function _assertTrue(bool condition) private pure {
        if (!condition) revert AssertionFailed();
    }

    function _assertEq(uint256 a, uint256 b) private pure {
        if (a != b) revert AssertionFailed();
    }

    function _assertEq(address a, address b) private pure {
        if (a != b) revert AssertionFailed();
    }

    function _assertEq(bytes32 a, bytes32 b) private pure {
        if (a != b) revert AssertionFailed();
    }

    function _assertEq(bool a, bool b) private pure {
        if (a != b) revert AssertionFailed();
    }
}
