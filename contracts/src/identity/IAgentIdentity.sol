// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The ERC-8004 identity-registry calls Checkweigh relies on.
///         On Aevum this is QDay's AgentIdentity registry.
interface IAgentIdentity {
    function register(string calldata agentURI) external returns (uint256 agentId);
    function ownerOf(uint256 agentId) external view returns (address);
    function getAgentWallet(uint256 agentId) external view returns (address);
    function tokenURI(uint256 agentId) external view returns (string memory);
}
