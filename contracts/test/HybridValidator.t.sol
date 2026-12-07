// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {KernelHelper, IKernelFactory, IEntryPoint, IKernel} from "./utils/KernelHelper.sol";
import {Aevum} from "./utils/Aevum.sol";
import {HybridValidator} from "../src/kernel/HybridValidator.sol";
import {IMLDSA65Verifier} from "../src/pq/IMLDSA65Verifier.sol";
import {PackedUserOperation} from "../src/kernel/IKernelModules.sol";

/// @notice Hybrid ECDSA + ML-DSA-65 Kernel root validator on live Aevum state.
contract HybridValidatorTest is KernelHelper {
    IMLDSA65Verifier verifier;
    HybridValidator hv;
    uint256 constant OWNER_KEY = 0x0A11CE;
    bytes32 constant PQ_SEED = keccak256("checkweigh test owner pq seed");
    bytes pk;

    function setUp() public {
        vm.createSelectFork("aevum", Aevum.FORK_BLOCK);
        verifier = IMLDSA65Verifier(deployCode("MLDSA65Verifier.sol:MLDSA65Verifier"));
        hv = new HybridValidator(verifier);
        pk = _pqPublicKey(PQ_SEED);
    }

    // ── ffi helpers ──────────────────────────────────────────────────────

    function _pqPublicKey(bytes32 seed) internal returns (bytes memory) {
        string[] memory cmd = new string[](4);
        cmd[0] = "node";
        cmd[1] = "test/ffi/mldsa.mjs";
        cmd[2] = "pk";
        cmd[3] = vm.toString(seed);
        return vm.ffi(cmd);
    }

    function _pqSign(bytes32 seed, bytes32 message, string memory ctx) internal returns (bytes memory) {
        string[] memory cmd = new string[](6);
        cmd[0] = "node";
        cmd[1] = "test/ffi/mldsa.mjs";
        cmd[2] = "sign";
        cmd[3] = vm.toString(seed);
        cmd[4] = vm.toString(message);
        cmd[5] = ctx;
        return vm.ffi(cmd);
    }

    function _hybridSig(uint256 ecdsaKey, bytes32 seed, bytes32 hash) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ecdsaKey, hash);
        return abi.encodePacked(r, s, v, _pqSign(seed, hash, "CHECKWEIGH-ROOT-v1"));
    }

    // ── verifier ─────────────────────────────────────────────────────────

    function test_verifierAcceptsFips204Signature() public {
        bytes32 m = keccak256("mandate");
        bytes memory sig = _pqSign(PQ_SEED, m, "CHECKWEIGH-ROOT-v1");
        assertEq(pk.length, 1952);
        assertEq(sig.length, 3309);
        uint256 g = gasleft();
        assertTrue(verifier.verify(pk, m, sig, "CHECKWEIGH-ROOT-v1"));
        emit log_named_uint("ml-dsa-65 verify gas", g - gasleft());
    }

    function test_verifierRejectsTamperedMessage() public {
        bytes memory sig = _pqSign(PQ_SEED, keccak256("a"), "CHECKWEIGH-ROOT-v1");
        assertFalse(verifier.verify(pk, keccak256("b"), sig, "CHECKWEIGH-ROOT-v1"));
    }

    function test_verifierRejectsWrongContext() public {
        bytes32 m = keccak256("a");
        bytes memory sig = _pqSign(PQ_SEED, m, "OTHER");
        assertFalse(verifier.verify(pk, m, sig, "CHECKWEIGH-ROOT-v1"));
    }

    // ── account flow ─────────────────────────────────────────────────────

    function _deployOp(bytes32 salt, bytes memory callData)
        internal
        returns (PackedUserOperation memory op, address sender)
    {
        bytes memory initData = _initData(_rootId(address(hv)), abi.encodePacked(vm.addr(OWNER_KEY), pk));
        sender = IKernelFactory(Aevum.KERNEL_FACTORY).getAddress(initData, salt);
        bytes memory initCode = abi.encodePacked(
            Aevum.KERNEL_FACTORY, abi.encodeWithSelector(IKernelFactory.createAccount.selector, initData, salt)
        );
        op = _userOp(sender, IEntryPoint(Aevum.ENTRYPOINT_V07).getNonce(sender, 0), initCode, callData, 14_000_000, 300_000);
        vm.deal(sender, 1 ether);
    }

    function _transferCall(address to, uint256 amount) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(
            IKernel.execute.selector,
            EXEC_MODE_SINGLE,
            abi.encodePacked(Aevum.TUSD8, uint256(0), abi.encodeWithSignature("transfer(address,uint256)", to, amount))
        );
    }

    function test_hybridRootDeploysAndExecutes() public {
        address bob = address(0xB0B);
        (PackedUserOperation memory op, address sender) = _deployOp(bytes32(uint256(1)), _transferCall(bob, 1_000_000));
        _fund(sender, 2_000_000);
        bytes32 h = IEntryPoint(Aevum.ENTRYPOINT_V07).getUserOpHash(op);
        op.signature = _hybridSig(OWNER_KEY, PQ_SEED, h);
        uint256 g = gasleft();
        vm.prank(address(0xF00D), address(0xF00D));
        _handle(op);
        emit log_named_uint("deploy + hybrid-validated userOp gas", g - gasleft());
        assertEq(_tusd8Balance(bob), 1_000_000);
        assertEq(hv.ownerOf(sender), vm.addr(OWNER_KEY));
        assertEq(hv.pkHashOf(sender), keccak256(pk));
        assertEq(keccak256(hv.publicKeyOf(sender)), keccak256(pk));
    }

    function test_ecdsaAloneIsRejected() public {
        (PackedUserOperation memory op, address sender) = _deployOp(bytes32(uint256(2)), _transferCall(address(0xB0B), 1));
        _fund(sender, 1);
        bytes32 h = IEntryPoint(Aevum.ENTRYPOINT_V07).getUserOpHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, h);
        op.signature = abi.encodePacked(r, s, v, new bytes(3309)); // valid ECDSA, junk post-quantum half
        vm.prank(address(0xF00D), address(0xF00D));
        vm.expectRevert();
        _handle(op);
    }

    function test_mldsaAloneIsRejected() public {
        (PackedUserOperation memory op, address sender) = _deployOp(bytes32(uint256(3)), _transferCall(address(0xB0B), 1));
        _fund(sender, 1);
        bytes32 h = IEntryPoint(Aevum.ENTRYPOINT_V07).getUserOpHash(op);
        op.signature = _hybridSig(0xBADBAD, PQ_SEED, h); // right ML-DSA key, wrong ECDSA key
        vm.prank(address(0xF00D), address(0xF00D));
        vm.expectRevert();
        _handle(op);
    }

    function test_erc1271HybridSignature() public {
        (PackedUserOperation memory op, address sender) = _deployOp(bytes32(uint256(4)), "");
        bytes32 h = IEntryPoint(Aevum.ENTRYPOINT_V07).getUserOpHash(op);
        op.signature = _hybridSig(OWNER_KEY, PQ_SEED, h);
        vm.prank(address(0xF00D), address(0xF00D));
        _handle(op);
        bytes32 msgHash = keccak256("owner approves");
        bytes32 wrapped = _kernelWrapped(sender, msgHash);
        bytes memory sig = abi.encodePacked(bytes1(0x00), _hybridSig(OWNER_KEY, PQ_SEED, wrapped));
        assertEq(IKernel(sender).isValidSignature(msgHash, sig), bytes4(0x1626ba7e));
    }
}
