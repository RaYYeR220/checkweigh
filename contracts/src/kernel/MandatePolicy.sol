// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPolicy, PackedUserOperation, MODULE_TYPE_POLICY, SIG_VALIDATION_SUCCESS, SIG_VALIDATION_FAILED} from "./IKernelModules.sol";
import {MandateRegistry} from "../mandates/MandateRegistry.sol";

/// @title MandatePolicy
/// @notice Kernel permission policy for an agent's session key, bound to one AP2 mandate.
///         The key can never act as the account (every user operation is refused) and can sign
///         exactly one kind of message: a tUSD8 transfer authorization the MandateRegistry has
///         already checked and approved for this mandate.
/// @dev Kernel v3.1 hands policies only the hash in the ERC-1271 path, so the checks live in the
///      registry and this policy matches the hash against what the registry approved.
contract MandatePolicy is IPolicy {
    MandateRegistry public immutable REGISTRY;
    address public immutable TOKEN;

    mapping(address account => mapping(bytes32 permissionId => bytes32 mandateId)) public mandateOf;

    event MandateBound(address indexed account, bytes32 indexed permissionId, bytes32 indexed mandateId);
    event MandateUnbound(address indexed account, bytes32 indexed permissionId);

    error InvalidInstallData();
    error MandateNotOwnedByAccount();

    constructor(MandateRegistry registry, address token) {
        REGISTRY = registry;
        TOKEN = token;
    }

    /// @param data bytes32 permissionId ‖ bytes32 mandateId (Kernel prepends the permission id).
    function onInstall(bytes calldata data) external payable {
        if (data.length != 64) revert InvalidInstallData();
        bytes32 permissionId = bytes32(data[0:32]);
        bytes32 mandateId = bytes32(data[32:64]);
        if (REGISTRY.mandateOf(mandateId).account != msg.sender) revert MandateNotOwnedByAccount();
        mandateOf[msg.sender][permissionId] = mandateId;
        emit MandateBound(msg.sender, permissionId, mandateId);
    }

    function onUninstall(bytes calldata data) external payable {
        bytes32 permissionId = bytes32(data[0:32]);
        delete mandateOf[msg.sender][permissionId];
        emit MandateUnbound(msg.sender, permissionId);
    }

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_POLICY;
    }

    function isInitialized(address) external pure returns (bool) {
        return true;
    }

    /// @notice The session key never sends user operations.
    function checkUserOpPolicy(bytes32, PackedUserOperation calldata) external payable returns (uint256) {
        return SIG_VALIDATION_FAILED;
    }

    function checkSignaturePolicy(bytes32 id, address sender, bytes32 hash, bytes calldata)
        external
        view
        returns (uint256)
    {
        bytes32 mandateId = mandateOf[msg.sender][id];
        if (mandateId == bytes32(0) || sender != TOKEN) return SIG_VALIDATION_FAILED;
        if (!REGISTRY.isActive(mandateId)) return SIG_VALIDATION_FAILED;
        if (REGISTRY.approvedMandateOf(msg.sender, hash) != mandateId) return SIG_VALIDATION_FAILED;
        return SIG_VALIDATION_SUCCESS;
    }
}
