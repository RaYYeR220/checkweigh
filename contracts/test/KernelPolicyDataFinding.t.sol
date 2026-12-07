// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {KernelHelper, IKernel} from "./utils/KernelHelper.sol";
import {Aevum} from "./utils/Aevum.sol";
import {DigestAllowPolicy} from "./utils/DigestAllowPolicy.sol";

/// @notice Reproduces a Kernel v3.1 behaviour (FEEDBACK.md): in the ERC-1271 permission path, a signature that
///         carries per-policy data fails, because the policy segment is sliced off a local copy and the signer
///         prefix check then runs on the original bytes. Only the hash reaches policies.
contract KernelPolicyDataFinding is KernelHelper {
    bytes4 constant PID = 0x00000bad;
    uint256 constant AGENT_KEY = 0xA6E47;
    DigestAllowPolicy policy;
    address account;

    function setUp() public {
        vm.createSelectFork("aevum", Aevum.FORK_BLOCK);
        policy = new DigestAllowPolicy();
        account = _createAccount(_rootId(Aevum.ECDSA_VALIDATOR), abi.encodePacked(vm.addr(0xA11CE)), bytes32(uint256(5)));
        _installPermission(account, PID, address(policy), "", vm.addr(AGENT_KEY));
    }

    function test_hashOnlySignatureValidates() public {
        bytes32 h = keccak256("approved digest");
        policy.allow(account, h);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(AGENT_KEY, _kernelWrapped(account, h));
        bytes memory sig = abi.encodePacked(bytes1(0x02), PID, bytes1(0xff), r, s, v);
        assertEq(IKernel(account).isValidSignature(h, sig), bytes4(0x1626ba7e));
    }

    function test_signatureWithPolicyDataReverts() public {
        bytes32 h = keccak256("approved digest");
        policy.allow(account, h);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(AGENT_KEY, _kernelWrapped(account, h));
        bytes memory policyData = abi.encode(uint256(42)); // anything the policy would want to inspect
        bytes memory sig = abi.encodePacked(bytes1(0x02), PID, bytes1(0x00), uint64(policyData.length), policyData, bytes1(0xff), r, s, v);
        vm.expectRevert(bytes4(keccak256("SignerPrefixNotPresent()")));
        IKernel(account).isValidSignature(h, sig);
    }
}
