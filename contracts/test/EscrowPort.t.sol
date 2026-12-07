// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AuthCaptureEscrow} from "../src/vendor/commerce-payments/AuthCaptureEscrow.sol";
import {ERC3009PaymentCollector} from "../src/vendor/commerce-payments/collectors/ERC3009PaymentCollector.sol";
import {KernelHelper} from "./utils/KernelHelper.sol";
import {DigestAllowPolicy} from "./utils/DigestAllowPolicy.sol";
import {Aevum} from "./utils/Aevum.sol";

/// @notice The Shanghai build of AuthCaptureEscrow running against live Aevum state:
///         a Kernel session key funds a hold through tUSD8 receiveWithAuthorization (ERC-1271).
contract EscrowPortTest is KernelHelper {
    AuthCaptureEscrow escrow;
    ERC3009PaymentCollector collector;
    DigestAllowPolicy policy;
    address account;
    uint256 constant AGENT_KEY = 0xA6E47;
    bytes4 constant PID = 0x00c0ffee;
    address constant SUPPLIER = address(0x5EED);

    function setUp() public {
        vm.createSelectFork("aevum", Aevum.FORK_BLOCK);
        escrow = new AuthCaptureEscrow();
        collector = new ERC3009PaymentCollector(address(escrow), Aevum.MULTICALL3);
        policy = new DigestAllowPolicy();
        account = _createAccount(_rootId(Aevum.ECDSA_VALIDATOR), abi.encodePacked(vm.addr(0xA11CE)), bytes32(uint256(1)));
        _installPermission(account, PID, address(policy), "", vm.addr(AGENT_KEY));
        _fund(account, 5_000_000);
    }

    function _info() internal view returns (AuthCaptureEscrow.PaymentInfo memory) {
        return AuthCaptureEscrow.PaymentInfo({
            operator: address(this),
            payer: account,
            receiver: SUPPLIER,
            token: Aevum.TUSD8,
            maxAmount: 2_000_000,
            preApprovalExpiry: uint48(block.timestamp + 600),
            authorizationExpiry: uint48(block.timestamp + 3600),
            refundExpiry: uint48(block.timestamp + 7200),
            minFeeBps: 0,
            maxFeeBps: 0,
            feeReceiver: address(0),
            salt: 42
        });
    }

    function _signHold(AuthCaptureEscrow.PaymentInfo memory p) internal returns (bytes memory) {
        AuthCaptureEscrow.PaymentInfo memory agnostic = _info();
        agnostic.payer = address(0);
        bytes32 digest = _receiveDigest(
            account, address(collector), p.maxAmount, 0, p.preApprovalExpiry, escrow.getHash(agnostic)
        );
        policy.allow(account, digest);
        return _permissionSig(PID, AGENT_KEY, account, digest);
    }

    function test_holdCapturePartialVoidRest() public {
        AuthCaptureEscrow.PaymentInfo memory p = _info();
        uint256 before = _tusd8Balance(account);
        escrow.authorize(p, 2_000_000, address(collector), _signHold(p));
        assertEq(_tusd8Balance(account), before - 2_000_000, "held");
        escrow.capture(p, 1_600_000, 0, address(0));
        escrow.void(p);
        assertEq(_tusd8Balance(SUPPLIER), 1_600_000, "supplier paid for delivered");
        assertEq(_tusd8Balance(account), before - 1_600_000, "rest released");
    }

    function test_overCaptureReverts() public {
        AuthCaptureEscrow.PaymentInfo memory p = _info();
        escrow.authorize(p, 2_000_000, address(collector), _signHold(p));
        vm.expectRevert();
        escrow.capture(p, 2_000_001, 0, address(0));
    }

    function test_secondCollectReverts() public {
        AuthCaptureEscrow.PaymentInfo memory p = _info();
        bytes memory sig = _signHold(p);
        escrow.authorize(p, 2_000_000, address(collector), sig);
        vm.expectRevert();
        escrow.authorize(p, 2_000_000, address(collector), sig);
    }

    function test_reclaimAfterExpiry() public {
        AuthCaptureEscrow.PaymentInfo memory p = _info();
        uint256 before = _tusd8Balance(account);
        escrow.authorize(p, 2_000_000, address(collector), _signHold(p));
        vm.warp(block.timestamp + 3601);
        vm.prank(account);
        escrow.reclaim(p);
        assertEq(_tusd8Balance(account), before);
    }
}
