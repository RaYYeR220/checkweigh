// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {StackFixture} from "./utils/StackFixture.sol";
import {Aevum} from "./utils/Aevum.sol";
import {IKernel, IKernelFactory, IEntryPoint, Execution} from "./utils/KernelHelper.sol";
import {HybridValidator} from "../src/kernel/HybridValidator.sol";
import {IMLDSA65Verifier} from "../src/pq/IMLDSA65Verifier.sol";
import {PackedUserOperation} from "../src/kernel/IKernelModules.sol";
import {MandateRegistry} from "../src/mandates/MandateRegistry.sol";
import {CheckweighOperator} from "../src/x402/CheckweighOperator.sol";
import {OpenMandate, Checkout, Line} from "../src/mandates/MandateTypes.sol";

interface IMulticall3 {
    struct Call3 {
        address target;
        bool allowFailure;
        bytes callData;
    }

    struct Result {
        bool success;
        bytes returnData;
    }

    function aggregate3(Call3[] calldata calls) external payable returns (Result[] memory);
}

/// @notice One night at the café, end to end on an Aevum fork:
///         a post-quantum owner sets up account + mandate + agent key in one user operation, the agent buys
///         from three suppliers, deliveries are counted in, and the owner revokes everything at dawn.
contract E2ETest is StackFixture {
    HybridValidator hybrid;
    bytes32 constant PQ_SEED = keccak256("lantern lane owner");
    bytes ownerPk;

    function setUp() public {
        _deployStack();
        hybrid = new HybridValidator(IMLDSA65Verifier(deployCode("MLDSA65Verifier.sol:MLDSA65Verifier")));
        ownerPk = _pq("pk", PQ_SEED, bytes32(0));
    }

    function _pq(string memory cmd, bytes32 seed, bytes32 message) internal returns (bytes memory) {
        string[] memory c = new string[](keccak256(bytes(cmd)) == keccak256("pk") ? 4 : 6);
        c[0] = "node";
        c[1] = "test/ffi/mldsa.mjs";
        c[2] = cmd;
        c[3] = vm.toString(seed);
        if (c.length == 6) {
            c[4] = vm.toString(message);
            c[5] = "CHECKWEIGH-ROOT-v1";
        }
        return vm.ffi(c);
    }

    function _ownerOp(address sender, bytes memory initCode, bytes memory callData) internal {
        PackedUserOperation memory op = _userOp(
            sender, IEntryPoint(Aevum.ENTRYPOINT_V07).getNonce(sender, 0), initCode, callData, 14_000_000, 2_000_000
        );
        bytes32 h = IEntryPoint(Aevum.ENTRYPOINT_V07).getUserOpHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, h);
        op.signature = abi.encodePacked(r, s, v, _pq("sign", PQ_SEED, h));
        vm.prank(address(0xF00D), address(0xF00D));
        _handle(op);
    }

    function _buy(Checkout memory co, uint256 merchantKey) internal returns (Presented memory p, bytes32 pih) {
        p = _prepare(mandateId, co, merchantKey);
        pih = escrow.getHash(p.pi);
        bytes memory fundingSig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        IMulticall3.Call3[] memory calls = new IMulticall3.Call3[](2);
        calls[0] = IMulticall3.Call3(
            address(registry), false, abi.encodeCall(MandateRegistry.present, (p.pm, p.agentSig, p.co, p.merchantSig, p.pi))
        );
        calls[1] = IMulticall3.Call3(
            address(operator),
            false,
            abi.encodeCall(
                CheckweighOperator.authorize,
                (p.pi, p.pi.maxAmount, address(collector), fundingSig, p.pi.receiver, address(policy), uint256(p.pmHash))
            )
        );
        IMulticall3(Aevum.MULTICALL3).aggregate3(calls);
    }

    function test_oneNightAtTheCafe() public {
        // ── 1. owner: account + mandate + agent key, one hybrid-signed user operation ──
        bytes memory initData = _initData(_rootId(address(hybrid)), abi.encodePacked(vm.addr(OWNER_KEY), ownerPk));
        bytes32 salt = bytes32(uint256(2026));
        account = IKernelFactory(Aevum.KERNEL_FACTORY).getAddress(initData, salt);
        bytes memory initCode =
            abi.encodePacked(Aevum.KERNEL_FACTORY, abi.encodeCall(IKernelFactory.createAccount, (initData, salt)));

        uint256 snap = vm.snapshotState();
        IKernelFactory(Aevum.KERNEL_FACTORY).createAccount(initData, salt);
        bytes memory install = _installPermissionCall(account, PID, address(sessionPolicy), abi.encodePacked(_mandateIdFor(account)), agent);
        vm.revertToState(snap);

        OpenMandate memory m = _mandate();
        m.account = account;
        Execution[] memory setup = new Execution[](2);
        setup[0] = Execution(address(registry), 0, abi.encodeCall(MandateRegistry.register, (m)));
        setup[1] = Execution(account, 0, install);
        vm.deal(account, 1 ether);
        _fund(account, 10_000_000);
        _ownerOp(account, initCode, _batch(setup));
        mandateId = registry.hashOpenMandate(m);
        assertTrue(registry.isActive(mandateId));
        assertEq(sessionPolicy.mandateOf(account, bytes32(PID)), mandateId);

        // ── 2. overnight: three orders, each held ──
        (Presented memory beansP, bytes32 beansPih) = _buy(_beansOrder(10, 200_000), beansKey);
        Line[] memory milk = new Line[](1);
        milk[0] = _line(SKU_OAT, 24, 50_000);
        (Presented memory milkP, bytes32 milkPih) = _buy(_checkout(dairyId, milk, "ORD-KD-0042"), dairyKey);
        Line[] memory cups = new Line[](1);
        cups[0] = _line(SKU_CUPS, 10, 40_000);
        (Presented memory cupsP, bytes32 cupsPih) = _buy(_checkout(beansId, cups, "ORD-HR-0002"), beansKey);
        assertEq(_tusd8Balance(account), 10_000_000 - 3_600_000, "3.60 held, nothing paid");

        // ── 3. morning: count-in ──
        _receipt(beansPih, _qty(8), 1); // short-shipped
        _receipt(milkPih, _qty(24), 1); // complete
        _dispute(cupsPih, "no delivery");
        vm.warp(beansP.co.deliverBy + 1);
        operator.settleOnReceipt(beansP.pi, uint256(beansP.pmHash));
        operator.settleOnReceipt(milkP.pi, uint256(milkP.pmHash));
        operator.releaseUndelivered(cupsP.pi, uint256(cupsP.pmHash));

        assertEq(_tusd8Balance(account), 10_000_000 - 2_800_000, "paid 2.80 for what arrived, 0.80 back");
        assertEq(_tusd8Balance(beans), 1_600_000 - 8_000);
        assertEq(_tusd8Balance(dairy), 1_200_000 - 6_000);
        (uint64 n, int128 avg) = _fillRate(beansId);
        assertEq(n, 2);
        assertEq(avg, 40); // (80 + 0) / 2

        // ── 4. dawn: owner revokes mandate + agent key, hybrid-signed ──
        Execution[] memory revoke = new Execution[](2);
        revoke[0] = Execution(address(registry), 0, abi.encodeCall(MandateRegistry.revoke, (mandateId)));
        revoke[1] = Execution(
            account, 0, abi.encodeCall(IKernel.uninstallValidation, (_permissionVId(PID), abi.encode(new bytes[](2)), bytes("")))
        );
        _ownerOp(account, "", _batch(revoke));
        assertFalse(registry.isActive(mandateId));

        Presented memory late = _prepare(mandateId, _beansOrder(5, 200_000), beansKey);
        vm.expectRevert(MandateRegistry.MandateInactive.selector);
        _present(late);
    }

    function _mandateIdFor(address acct) internal view returns (bytes32) {
        OpenMandate memory m = _mandate();
        m.account = acct;
        return registry.hashOpenMandate(m);
    }
}
