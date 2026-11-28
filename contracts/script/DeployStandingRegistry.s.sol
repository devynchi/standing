// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {StandingRegistry} from "../src/standing/StandingRegistry.sol";
import {MockAgentId} from "../src/standing/MockAgentId.sol";

interface Vm {
    function envAddress(string calldata name) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DeployStandingRegistry {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant CANONICAL_BSC_AGENT_ID = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;
    uint256 private constant BSC_MAINNET_CHAIN_ID = 56;

    error InvalidDeployConfig();
    error PostDeployCheckFailed();

    function run() external returns (StandingRegistry registry) {
        address agentIdAddress = VM.envAddress("AGENT_ID_ADDRESS");
        address attestorAddress = VM.envAddress("ATTESTOR_ADDRESS");
        if (agentIdAddress == address(0) || attestorAddress == address(0)) revert InvalidDeployConfig();
        if (agentIdAddress.code.length == 0) revert InvalidDeployConfig();
        if (block.chainid == BSC_MAINNET_CHAIN_ID && agentIdAddress != CANONICAL_BSC_AGENT_ID) {
            revert InvalidDeployConfig();
        }
        VM.startBroadcast();
        registry = new StandingRegistry(agentIdAddress, attestorAddress);
        VM.stopBroadcast();
        if (
            address(registry.agentIdContract()) != agentIdAddress
                || registry.attestor() != attestorAddress
                || address(registry).balance != 0
        ) {
            revert PostDeployCheckFailed();
        }
    }

    function runLocal() external returns (MockAgentId mockAgentId, StandingRegistry registry) {
        if (block.chainid == BSC_MAINNET_CHAIN_ID) revert InvalidDeployConfig();
        address attestorAddress = VM.envAddress("ATTESTOR_ADDRESS");
        if (attestorAddress == address(0)) revert InvalidDeployConfig();
        VM.startBroadcast();
        mockAgentId = new MockAgentId();
        registry = new StandingRegistry(address(mockAgentId), attestorAddress);
        VM.stopBroadcast();
        if (
            address(registry.agentIdContract()) != address(mockAgentId)
                || registry.attestor() != attestorAddress
                || address(registry).balance != 0
        ) {
            revert PostDeployCheckFailed();
        }
    }
}
