// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {StackFixture} from "./utils/StackFixture.sol";
import {CheckweighOperator} from "../src/x402/CheckweighOperator.sol";
import {GoodsReceipt} from "../src/receipts/GoodsReceipt.sol";
import {OpenMandate, Checkout, Line} from "../src/mandates/MandateTypes.sol";
import {AuthCaptureEscrow} from "../src/vendor/commerce-payments/AuthCaptureEscrow.sol";

/// @notice Hold → count-in → settle on a live Aevum fork, with the café's Kernel account paying.
contract CheckweighOperatorTest is StackFixture {
    function setUp() public {
        _deployStack();
        _setUpCafe(_mandate());
    }

    // ── the happy paths ──────────────────────────────────────────────────

    function test_shortShipPaysOnlyWhatArrived() public {
        uint256 cafeBefore = _tusd8Balance(account);
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        assertEq(_tusd8Balance(account), cafeBefore - 2_000_000, "2.00 held");

        _receipt(pih, _qty(8), 1); // 8 of 10 bags counted in
        vm.warp(p.co.deliverBy + 1); // delivery date passed: order closes on settle
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));

        uint256 fee = 1_600_000 * 50 / 10_000;
        assertEq(_tusd8Balance(beans), 1_600_000 - fee, "supplier paid for 8 bags");
        assertEq(_tusd8Balance(feeReceiver), fee, "fee");
        assertEq(_tusd8Balance(account), cafeBefore - 1_600_000, "0.40 back to the cafe");
        (uint96 budgetLeft, uint16 ordersLeft) = policy.remaining(mandateId);
        assertEq(budgetLeft, 6_000_000 - 1_600_000, "undelivered value returns to the budget");
        assertEq(ordersLeft, 4);
        (uint64 n, int128 fill) = _fillRate(beansId);
        assertEq(n, 1);
        assertEq(fill, 80);
    }

    function test_completeDeliverySettlesAtOnce() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(10), 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash)); // no need to wait for the delivery date
        assertEq(_tusd8Balance(beans), 2_000_000 - 10_000);
        assertTrue(operator.closed(pih));
    }

    function test_partialReceiptBeforeDeadlineKeepsTheRestHeld() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(6), 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        (uint120 capturable, uint120 refundable) = _held(pih);
        assertEq(refundable, 1_200_000, "6 bags paid");
        assertEq(capturable, 800_000, "4 bags still held");
        _receipt(pih, _qty(10), 2); // the rest arrives
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        (capturable, refundable) = _held(pih);
        assertEq(refundable, 2_000_000);
        assertEq(capturable, 0);
    }

    // ── supplier-side tricks ─────────────────────────────────────────────

    function test_supplierCannotCaptureMoreThanCountedIn() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(8), 1);
        CheckweighOperator.ExpectedBalances memory e = CheckweighOperator.ExpectedBalances(2_000_000, 0);
        bytes memory sigFull = _merchantSig(
            beansKey,
            keccak256(abi.encode(operator.CAPTURE_TYPEHASH(), pih, uint256(2_000_000), uint256(0), feeReceiver, e.capturableAmount, e.refundableAmount))
        );
        vm.expectRevert(CheckweighOperator.AuthorizationDenied.selector);
        operator.capture(p.pi, 2_000_000, 0, feeReceiver, beans, address(policy), uint256(p.pmHash), e, sigFull);

        bytes memory sigOk = _merchantSig(
            beansKey,
            keccak256(abi.encode(operator.CAPTURE_TYPEHASH(), pih, uint256(1_600_000), uint256(8_000), feeReceiver, e.capturableAmount, e.refundableAmount))
        );
        operator.capture(p.pi, 1_600_000, 8_000, feeReceiver, beans, address(policy), uint256(p.pmHash), e, sigOk);
        assertEq(_tusd8Balance(beans), 1_600_000 - 8_000, "the fee is fixed at 0.5%");
    }

    function test_captureSignatureIsSingleUse() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(10), 1);
        CheckweighOperator.ExpectedBalances memory e = CheckweighOperator.ExpectedBalances(2_000_000, 0);
        bytes memory sig = _merchantSig(
            beansKey,
            keccak256(abi.encode(operator.CAPTURE_TYPEHASH(), pih, uint256(800_000), uint256(4_000), feeReceiver, e.capturableAmount, e.refundableAmount))
        );
        operator.capture(p.pi, 800_000, 4_000, feeReceiver, beans, address(policy), uint256(p.pmHash), e, sig);
        vm.expectRevert(CheckweighOperator.UnexpectedPaymentState.selector);
        operator.capture(p.pi, 800_000, 4_000, feeReceiver, beans, address(policy), uint256(p.pmHash), e, sig);
    }

    function test_captureNeedsTheSuppliersConsent() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(10), 1);
        CheckweighOperator.ExpectedBalances memory e = CheckweighOperator.ExpectedBalances(2_000_000, 0);
        bytes memory forged = _merchantSig(
            dairyKey,
            keccak256(abi.encode(operator.CAPTURE_TYPEHASH(), pih, uint256(1), uint256(0), feeReceiver, e.capturableAmount, e.refundableAmount))
        );
        vm.expectRevert(CheckweighOperator.InvalidSignature.selector);
        operator.capture(p.pi, 1, 0, feeReceiver, beans, address(policy), uint256(p.pmHash), e, forged);
    }

    function test_noInstantCharge() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        bytes32 pih = escrow.getHash(p.pi);
        bytes memory fundingSig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        bytes memory consent = _merchantSig(
            beansKey,
            keccak256(abi.encode(operator.CHARGE_TYPEHASH(), pih, uint256(2_000_000), address(collector), keccak256(fundingSig), uint256(0), address(0)))
        );
        vm.expectRevert(CheckweighOperator.AuthorizationDenied.selector);
        operator.charge(p.pi, 2_000_000, address(collector), fundingSig, 0, address(0), beans, address(policy), uint256(p.pmHash), consent);
    }

    function test_holdBoundToTheSignedPolicy() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        bytes memory fundingSig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        vm.expectRevert(CheckweighOperator.SaltMismatch.selector);
        operator.authorize(p.pi, p.pi.maxAmount, address(collector), fundingSig, beans, address(policy), 12345);
        vm.expectRevert(CheckweighOperator.InvalidPolicy.selector);
        operator.authorize(p.pi, p.pi.maxAmount, address(collector), fundingSig, beans, address(0xBAD), uint256(p.pmHash));
    }

    // ── no delivery / silence ────────────────────────────────────────────

    function test_noShowDisputedIsReleasedInFull() public {
        uint256 cafeBefore = _tusd8Balance(account);
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _dispute(pih, "nothing arrived");
        vm.expectRevert(CheckweighOperator.NotReleasable.selector); // not before the delivery date
        operator.releaseUndelivered(p.pi, uint256(p.pmHash));
        vm.warp(p.co.deliverBy + 1);
        operator.releaseUndelivered(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(account), cafeBefore, "every cent back");
        assertEq(_tusd8Balance(beans), 0);
        vm.warp(p.co.deliverBy + 3 days);
        vm.expectRevert(CheckweighOperator.NotClaimable.selector);
        operator.claimAfterWindow(p.pi, uint256(p.pmHash));
        (, int128 fill) = _fillRate(beansId);
        assertEq(fill, 0);
    }

    function test_silentBuyerSupplierClaimsAfterWindow() public {
        (Presented memory p,) = _hold(_beansOrder(10, 200_000), beansKey);
        vm.warp(p.co.deliverBy + 12 hours);
        vm.expectRevert(CheckweighOperator.NotClaimable.selector); // still inside the acceptance window
        operator.claimAfterWindow(p.pi, uint256(p.pmHash));
        vm.warp(p.co.deliverBy + 1 days + 1);
        operator.claimAfterWindow(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(beans), 2_000_000 - 10_000);
    }

    function test_disputeClosesWithTheWindow() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        vm.warp(p.co.deliverBy + 1 days + 1);
        bytes memory sig = _disputeSig(pih, "too late");
        vm.expectRevert(GoodsReceipt.DisputeWindowClosed.selector);
        receipts.dispute(pih, "too late", sig);
    }

    function test_arbiterSettlesADispute() public {
        uint256 arbiterKey = 0xA2B1;
        uint256 arbiterId = _registerMerchant(vm.addr(arbiterKey), "data:application/json,{\"name\":\"Sham Shui Po Trade Arbiter\"}");
        OpenMandate memory m = _mandate();
        m.arbiterId = arbiterId;
        m.salt = "with arbiter";
        m.account = account;
        vm.prank(account);
        bytes32 arbitrated = registry.register(m);
        bytes4 pid2 = 0x0000ca1f;
        _installPermission(account, pid2, address(sessionPolicy), abi.encodePacked(arbitrated), agent);

        Presented memory p = _prepare(arbitrated, _beansOrder(10, 200_000), beansKey);
        (, bytes32 pih) = _present(p);
        operator.authorize(
            p.pi, p.pi.maxAmount, address(collector), _permissionSig(pid2, agentKey, account, registry.digestFor(p.pi)),
            beans, address(policy), uint256(p.pmHash)
        );
        _dispute(pih, "supplier says 10, we counted 5");
        uint32[] memory five = _qty(5);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            arbiterKey,
            receipts.hashTypedData(keccak256(abi.encode(receipts.RECEIPT_TYPEHASH(), pih, keccak256(abi.encodePacked(five)), uint16(1))))
        );
        receipts.record(pih, five, 1, abi.encodePacked(r, s, v));
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(beans), 1_000_000 - 5_000);
        assertTrue(receipts.receiptOf(pih).arbitrated);
    }

    // ── receipts ─────────────────────────────────────────────────────────

    function test_receiptCannotExceedTheOrder() public {
        (, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        uint32[] memory eleven = _qty(11);
        bytes memory sig = _receiptSig(agentKey, pih, eleven, 1);
        vm.expectRevert(abi.encodeWithSelector(GoodsReceipt.ExceedsOrdered.selector, 0));
        receipts.record(pih, eleven, 1, sig);
    }

    function test_receiptCannotGoBackwards() public {
        (, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(8), 1);
        bytes memory down = _receiptSig(agentKey, pih, _qty(7), 2);
        vm.expectRevert(abi.encodeWithSelector(GoodsReceipt.QuantityDecreased.selector, 0));
        receipts.record(pih, _qty(7), 2, down);
        bytes memory stale = _receiptSig(agentKey, pih, _qty(9), 1);
        vm.expectRevert(GoodsReceipt.StaleReceipt.selector);
        receipts.record(pih, _qty(9), 1, stale);
    }

    function test_strangersCannotCountIn() public {
        (, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        uint32[] memory ten = _qty(10);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            beansKey, // the supplier tries to confirm its own delivery
            receipts.hashTypedData(keccak256(abi.encode(receipts.RECEIPT_TYPEHASH(), pih, keccak256(abi.encodePacked(ten)), uint16(1))))
        );
        vm.expectRevert(GoodsReceipt.BadSigner.selector);
        receipts.record(pih, ten, 1, abi.encodePacked(r, s, v));
    }

    // ── budget & recurrence ──────────────────────────────────────────────

    function _cupsOrder(uint32 sleeves, bytes32 ref) internal view returns (Checkout memory) {
        Line[] memory lines = new Line[](1);
        lines[0] = _line(SKU_CUPS, sleeves, 40_000);
        return _checkout(beansId, lines, ref);
    }

    function test_weeklyBudgetHolds() public {
        Line[] memory big = new Line[](2);
        big[0] = _line(SKU_BEANS, 10, 200_000); // 2.00
        big[1] = _line(SKU_OAT, 20, 50_000); // 1.00 → 3.00 per order
        _hold(_checkout(beansId, big, "A"), beansKey);
        _hold(_checkout(beansId, big, "B"), beansKey); // 6.00 of 6.00 used
        Presented memory p = _prepare(mandateId, _cupsOrder(1, "C"), beansKey);
        _present(p);
        bytes memory sig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        vm.expectRevert(CheckweighOperator.AuthorizationDenied.selector);
        operator.authorize(p.pi, p.pi.maxAmount, address(collector), sig, beans, address(policy), uint256(p.pmHash));
    }

    function test_ordersPerWeekHolds() public {
        _hold(_cupsOrder(1, "1"), beansKey);
        _hold(_cupsOrder(1, "2"), beansKey);
        _hold(_cupsOrder(1, "3"), beansKey);
        _hold(_cupsOrder(1, "4"), beansKey);
        _hold(_cupsOrder(1, "5"), beansKey);
        Presented memory p = _prepare(mandateId, _cupsOrder(1, "6"), beansKey);
        _present(p);
        bytes memory sig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        vm.expectRevert(CheckweighOperator.AuthorizationDenied.selector);
        operator.authorize(p.pi, p.pi.maxAmount, address(collector), sig, beans, address(policy), uint256(p.pmHash));
        vm.warp(block.timestamp + 7 days); // next week
        _hold(_cupsOrder(1, "7"), beansKey);
    }

    function test_releaseCreditsThePeriodTheHoldWasPlacedIn() public {
        vm.warp(block.timestamp + 7 days - 2 hours); // last hours of week 0
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _dispute(pih, "nothing arrived");
        vm.warp(p.co.deliverBy + 1); // now in week 1
        operator.releaseUndelivered(p.pi, uint256(p.pmHash));
        (uint96 week0Spent,) = policy.usage(mandateId, 0);
        (uint96 week1Spent,) = policy.usage(mandateId, 1);
        assertEq(week0Spent, 0);
        assertEq(week1Spent, 0);
    }

    function test_revokeBetweenPresentAndHold() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        vm.prank(account);
        registry.revoke(mandateId);
        bytes memory sig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        vm.expectRevert(CheckweighOperator.AuthorizationDenied.selector);
        operator.authorize(p.pi, p.pi.maxAmount, address(collector), sig, beans, address(policy), uint256(p.pmHash));
    }

    function test_settleTwiceReverts() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(10), 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        vm.expectRevert(CheckweighOperator.AlreadyClosed.selector);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
    }

    /// @dev Regression: a capture whose fee rounds to zero must still pass the escrow's fee-receiver check.
    function test_tinyCaptureWithZeroFeeSettles() public {
        Line[] memory lines = new Line[](1);
        lines[0] = _line(SKU_OAT, 1, 150); // 0.000150 tUSD8 → fee rounds to 0
        (Presented memory p, bytes32 pih) = _hold(_checkout(beansId, lines, "TINY"), beansKey);
        _receipt(pih, _qty(1), 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(beans), 150);
    }
}
