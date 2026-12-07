// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPolicy, PackedUserOperation} from "../../src/kernel/IKernelModules.sol";

/// @notice Test-only Kernel policy: the session key may sign exactly the digests the test allows.
contract DigestAllowPolicy is IPolicy {
    mapping(address account => mapping(bytes32 digest => bool)) public allowed;

    function allow(address account, bytes32 digest) external {
        allowed[account][digest] = true;
    }

    function onInstall(bytes calldata) external payable {}
    function onUninstall(bytes calldata) external payable {}

    function isModuleType(uint256 t) external pure returns (bool) {
        return t == 5;
    }

    function isInitialized(address) external pure returns (bool) {
        return true;
    }

    function checkUserOpPolicy(bytes32, PackedUserOperation calldata) external payable returns (uint256) {
        return 1;
    }

    function checkSignaturePolicy(bytes32, address, bytes32 hash, bytes calldata) external view returns (uint256) {
        return allowed[msg.sender][hash] ? 0 : 1;
    }
}
