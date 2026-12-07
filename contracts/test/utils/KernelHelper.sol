// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Aevum} from "./Aevum.sol";
import {PackedUserOperation} from "../../src/kernel/IKernelModules.sol";

struct ValidationConfig {
    uint32 nonce;
    address hook;
}

struct Execution {
    address target;
    uint256 value;
    bytes callData;
}

interface IKernel {
    function initialize(bytes21 rootValidator, address hook, bytes calldata validatorData, bytes calldata hookData, bytes[] calldata initConfig) external;
    function installValidations(bytes21[] calldata vIds, ValidationConfig[] memory configs, bytes[] calldata validationData, bytes[] calldata hookData) external payable;
    function uninstallValidation(bytes21 vId, bytes calldata deinitData, bytes calldata hookDeinitData) external payable;
    function currentNonce() external view returns (uint32);
    function execute(bytes32 mode, bytes calldata executionCalldata) external payable;
    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4);
}

interface IKernelFactory {
    function createAccount(bytes calldata data, bytes32 salt) external payable returns (address);
    function getAddress(bytes calldata data, bytes32 salt) external view returns (address);
}

interface IEntryPoint {
    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(PackedUserOperation calldata userOp) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256);
    function depositTo(address account) external payable;
}

interface IFiatToken {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

/// @notice Fork-test helpers for Kernel v3.1 accounts on Aevum.
abstract contract KernelHelper is Test {
    bytes32 internal constant KERNEL_WRAPPER_TYPE_HASH = 0x1547321c374afde8a591d972a084b071c594c275e36724931ff96c25f2999c83;
    bytes32 internal constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH =
        keccak256("ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)");
    bytes32 internal constant EXEC_MODE_SINGLE = bytes32(0);
    bytes32 internal constant EXEC_MODE_BATCH = bytes32(uint256(1) << 248);

    function _rootId(address validator) internal pure returns (bytes21) {
        return bytes21(abi.encodePacked(bytes1(0x01), validator));
    }

    function _permissionVId(bytes4 pid) internal pure returns (bytes21) {
        return bytes21(abi.encodePacked(bytes1(0x02), pid, bytes16(0)));
    }

    function _initData(bytes21 root, bytes memory validatorData) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IKernel.initialize.selector, root, address(0), validatorData, bytes(""), new bytes[](0));
    }

    function _createAccount(bytes21 root, bytes memory validatorData, bytes32 salt) internal returns (address) {
        return IKernelFactory(Aevum.KERNEL_FACTORY).createAccount(_initData(root, validatorData), salt);
    }

    function _permissionInstallData(address policy, bytes memory policyData, address signer, address signerKey)
        internal
        pure
        returns (bytes memory)
    {
        bytes[] memory perm = new bytes[](2);
        perm[0] = abi.encodePacked(bytes2(0x0000), policy, policyData);
        perm[1] = abi.encodePacked(bytes2(0x0000), signer, signerKey);
        return abi.encode(perm);
    }

    function _installPermissionCall(address account, bytes4 pid, address policy, bytes memory policyData, address agent)
        internal
        view
        returns (bytes memory)
    {
        bytes21[] memory vIds = new bytes21[](1);
        vIds[0] = _permissionVId(pid);
        ValidationConfig[] memory cfg = new ValidationConfig[](1);
        cfg[0] = ValidationConfig({nonce: IKernel(account).currentNonce(), hook: address(1)});
        bytes[] memory vdata = new bytes[](1);
        vdata[0] = _permissionInstallData(policy, policyData, Aevum.ECDSA_SIGNER, agent);
        return abi.encodeWithSelector(IKernel.installValidations.selector, vIds, cfg, vdata, new bytes[](1));
    }

    function _installPermission(address account, bytes4 pid, address policy, bytes memory policyData, address agent) internal {
        bytes memory call = _installPermissionCall(account, pid, policy, policyData, agent);
        vm.prank(Aevum.ENTRYPOINT_V07);
        (bool ok, bytes memory ret) = account.call(call);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _uninstallPermission(address account, bytes4 pid) internal {
        vm.prank(Aevum.ENTRYPOINT_V07);
        IKernel(account).uninstallValidation(_permissionVId(pid), abi.encode(new bytes[](2)), "");
    }

    function _kernelWrapped(address account, bytes32 hash) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Kernel"),
                keccak256("0.3.1"),
                block.chainid,
                account
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(KERNEL_WRAPPER_TYPE_HASH, hash))));
    }

    /// @dev Kernel v3.1 permission-mode ERC-1271 signature: 0x02 ‖ pid ‖ 0xff ‖ ecdsa(wrapped hash).
    function _permissionSig(bytes4 pid, uint256 key, address account, bytes32 hash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, _kernelWrapped(account, hash));
        return abi.encodePacked(bytes1(0x02), pid, bytes1(0xff), r, s, v);
    }

    function _receiveDigest(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce)
        internal
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encodePacked(
                "\x19\x01",
                IFiatToken(Aevum.TUSD8).DOMAIN_SEPARATOR(),
                keccak256(abi.encode(RECEIVE_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce))
            )
        );
    }

    function _fund(address to, uint256 amount) internal {
        vm.prank(Aevum.TUSD8_WHALE);
        IFiatToken(Aevum.TUSD8).transfer(to, amount);
    }

    function _tusd8Balance(address who) internal view returns (uint256) {
        return IFiatToken(Aevum.TUSD8).balanceOf(who);
    }

    function _userOp(address sender, uint256 nonce, bytes memory initCode, bytes memory callData, uint128 verificationGas, uint128 callGas)
        internal
        pure
        returns (PackedUserOperation memory op)
    {
        op.sender = sender;
        op.nonce = nonce;
        op.initCode = initCode;
        op.callData = callData;
        op.accountGasLimits = bytes32(uint256(verificationGas) << 128 | uint256(callGas));
        op.preVerificationGas = 100_000;
        op.gasFees = bytes32(uint256(1 gwei) << 128 | uint256(1 gwei));
    }

    function _handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        IEntryPoint(Aevum.ENTRYPOINT_V07).handleOps(ops, payable(address(0xBEEF)));
    }

    function _batch(Execution[] memory execs) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IKernel.execute.selector, EXEC_MODE_BATCH, abi.encode(execs));
    }
}
