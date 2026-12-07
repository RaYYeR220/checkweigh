// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixture} from "./utils/Fixture.sol";
import {IKernel, IEntryPoint} from "./utils/KernelHelper.sol";
import {Aevum} from "./utils/Aevum.sol";
import {MandatePolicy} from "../src/kernel/MandatePolicy.sol";
import {AuthCaptureEscrow} from "../src/vendor/commerce-payments/AuthCaptureEscrow.sol";
import {PackedUserOperation} from "../src/kernel/IKernelModules.sol";

/// @notice The agent's session key inside a real Kernel v3.1 account on Aevum, bound to a mandate.
contract MandatePolicyTest is Fixture {
    MandatePolicy policy;
    bytes32 mandateId;
    bytes4 constant PID = 0x0000ca1e;
    uint256 constant OWNER_KEY = 0x0A11CE;

    function setUp() public {
        _forkAndDeployCore();
        registry.wire(address(this), makeAddr("x402-policy"), feeReceiver); // this test acts as the escrow operator
        policy = new MandatePolicy(registry, Aevum.TUSD8);
        account = _createAccount(_rootId(Aevum.ECDSA_VALIDATOR), abi.encodePacked(vm.addr(OWNER_KEY)), bytes32(uint256(77)));
        vm.prank(account);
        mandateId = registry.register(_mandate());
        _installPermission(account, PID, address(policy), abi.encodePacked(mandateId), agent);
        _fund(account, 10_000_000);
    }

    function _agentFundingSig(AuthCaptureEscrow.PaymentInfo memory pi) internal view returns (bytes memory) {
        return _permissionSig(PID, agentKey, account, registry.digestFor(pi));
    }

    function test_policyBoundToMandate() public view {
        assertEq(policy.mandateOf(account, bytes32(PID)), mandateId);
    }

    function test_agentFundsPresentedHold() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        uint256 before = _tusd8Balance(account);
        escrow.authorize(p.pi, p.pi.maxAmount, address(collector), _agentFundingSig(p.pi));
        assertEq(_tusd8Balance(account), before - 2_000_000);
    }

    function test_agentCannotFundUnpresentedHold() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        bytes memory sig = _agentFundingSig(p.pi); // never presented → never approved
        vm.expectRevert();
        escrow.authorize(p.pi, p.pi.maxAmount, address(collector), sig);
    }

    function test_signatureOnlyValidForTheToken() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        bytes32 digest = registry.digestFor(p.pi);
        bytes memory sig = _permissionSig(PID, agentKey, account, digest);
        vm.expectRevert(); // asked by anything other than tUSD8 → policy fails
        IKernel(account).isValidSignature(digest, sig);
        vm.prank(Aevum.TUSD8);
        assertEq(IKernel(account).isValidSignature(digest, sig), bytes4(0x1626ba7e));
    }

    function test_revokedMandateStopsSigning() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        vm.prank(account);
        registry.revoke(mandateId);
        bytes memory sig = _agentFundingSig(p.pi);
        vm.expectRevert();
        escrow.authorize(p.pi, p.pi.maxAmount, address(collector), sig);
    }

    function test_uninstalledPermissionStopsSigning() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        _uninstallPermission(account, PID);
        bytes memory sig = _agentFundingSig(p.pi);
        vm.expectRevert();
        escrow.authorize(p.pi, p.pi.maxAmount, address(collector), sig);
    }

    function test_agentCannotSendUserOps() public {
        bytes memory drain = abi.encodeWithSelector(
            IKernel.execute.selector,
            EXEC_MODE_SINGLE,
            abi.encodePacked(Aevum.TUSD8, uint256(0), abi.encodeWithSignature("transfer(address,uint256)", agent, 1_000_000))
        );
        uint192 key = uint192(uint256(bytes32(abi.encodePacked(bytes1(0x00), bytes1(0x02), PID, bytes16(0), bytes2(0), bytes8(0)))) >> 64);
        PackedUserOperation memory op =
            _userOp(account, IEntryPoint(Aevum.ENTRYPOINT_V07).getNonce(account, key), "", drain, 500_000, 200_000);
        vm.deal(account, 1 ether);
        bytes32 h = IEntryPoint(Aevum.ENTRYPOINT_V07).getUserOpHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, h);
        op.signature = abi.encodePacked(bytes1(0xff), r, s, v);
        vm.prank(address(0xF00D), address(0xF00D));
        vm.expectRevert();
        _handle(op);
        assertEq(_tusd8Balance(agent), 0);
    }

    function test_cannotBindSomeoneElsesMandate() public {
        address other = _createAccount(_rootId(Aevum.ECDSA_VALIDATOR), abi.encodePacked(vm.addr(OWNER_KEY)), bytes32(uint256(78)));
        bytes memory install = _installPermissionCall(other, PID, address(policy), abi.encodePacked(mandateId), agent);
        vm.prank(Aevum.ENTRYPOINT_V07);
        (bool ok,) = other.call(install);
        assertFalse(ok, "binding another account's mandate must fail");
        assertEq(policy.mandateOf(other, bytes32(PID)), bytes32(0));
    }
}
