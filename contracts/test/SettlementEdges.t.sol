// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {StackFixture} from "./utils/StackFixture.sol";
import {CheckweighOperator} from "../src/x402/CheckweighOperator.sol";
import {GoodsReceipt} from "../src/receipts/GoodsReceipt.sol";
import {MandateRegistry} from "../src/mandates/MandateRegistry.sol";
import {OpenMandate, Checkout, PaymentMandate} from "../src/mandates/MandateTypes.sol";
import {AuthCaptureEscrow} from "../src/vendor/commerce-payments/AuthCaptureEscrow.sol";

/// @notice Edges of the hold lifecycle: delivery dates, fixed payment terms, the acceptance window,
///         revocation, arbitration and the supplier's fill-rate record.
contract SettlementEdgesTest is StackFixture {
    uint256 internal constant ARBITER_KEY = 0xA2B1;

    function setUp() public {
        _deployStack();
        _setUpCafe(_mandate());
    }

    // ── payment terms are fixed by the mandate and the cart ─────────────

    function test_cartCannotPushDeliveryPastTheMaximumLead() public {
        Checkout memory co = _beansOrder(10, 200_000);
        co.deliverBy = uint48(block.timestamp + 31 days);
        Presented memory p = _prepare(mandateId, co, beansKey);
        vm.expectRevert(MandateRegistry.DeliveryTooFar.selector);
        _present(p);

        co.deliverBy = uint48(block.timestamp + 30 days);
        p = _prepare(mandateId, co, beansKey);
        _present(p);
    }

    function test_everyPaymentInfoTermIsFixed() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        AuthCaptureEscrow.PaymentInfo memory canonical = registry.paymentInfoFor(mandateId, p.co, p.pmHash);
        assertEq(escrow.getHash(canonical), escrow.getHash(p.pi), "paymentInfoFor = what present accepts");

        _expectTermRefused(p, 5, _withPreApproval(p.pi, p.pi.preApprovalExpiry - 1));
        _expectTermRefused(p, 6, _withAuthExpiry(p.pi, p.pi.authorizationExpiry + 365 days));
        _expectTermRefused(p, 6, _withAuthExpiry(p.pi, uint48(p.co.deliverBy) + 1 days)); // claim window would never open
        _expectTermRefused(p, 7, _withFees(p.pi, 0, 50));
        _expectTermRefused(p, 7, _withFees(p.pi, 50, 49));
        _expectTermRefused(p, 10, _withRefundExpiry(p.pi, p.pi.refundExpiry + 1));
        _present(p);
    }

    function test_registerRefusesAnUnboundedAcceptanceWindow() public {
        OpenMandate memory m = _mandate();
        m.account = account;
        m.salt = "window";
        m.acceptanceWindow = 0;
        vm.prank(account);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidMandate.selector, uint8(7)));
        registry.register(m);
        m.acceptanceWindow = 31 days;
        vm.prank(account);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidMandate.selector, uint8(7)));
        registry.register(m);
    }

    // ── nobody else can burn the café's cart ────────────────────────────

    function test_someoneElsesMandateCannotBurnTheCafesCart() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);

        // a stranger registers a look-alike mandate from its own wallet and presents the café's cart first
        uint256 strangerAgentKey = 0xBAD2;
        OpenMandate memory m = _mandate();
        address stranger = vm.addr(0xBAD1);
        m.account = stranger;
        m.agent = vm.addr(strangerAgentKey);
        m.salt = "stranger";
        vm.prank(stranger);
        bytes32 strangerMandate = registry.register(m);
        PaymentMandate memory spm = _paymentMandate(strangerMandate, p.co);
        bytes32 spmHash = registry.hashPaymentMandate(spm);
        registry.present(
            spm, _sign(strangerAgentKey, spmHash), p.co, p.merchantSig, registry.paymentInfoFor(strangerMandate, p.co, spmHash)
        );

        // the café's own payment still goes through, once
        (, bytes32 pih) = _present(p);
        operator.authorize(
            p.pi, p.pi.maxAmount, address(collector), _permissionSig(PID, agentKey, account, registry.digestFor(p.pi)),
            beans, address(policy), uint256(p.pmHash)
        );
        (uint120 capturable,) = _held(pih);
        assertEq(capturable, 2_000_000);
        assertEq(registry.paymentOfCheckout(account, p.pm.checkoutHash), pih);
    }

    // ── the acceptance window is final ───────────────────────────────────

    function test_noCountInAfterTheWindowClosed() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        vm.warp(p.co.deliverBy + ACCEPTANCE_WINDOW + 1);
        uint32[] memory none = _qty(0);
        bytes memory sig = _receiptSig(agentKey, pih, none, 1);
        vm.expectRevert(GoodsReceipt.ReceiptWindowClosed.selector);
        receipts.record(pih, none, 1, sig);
        vm.prank(account);
        vm.expectRevert(GoodsReceipt.ReceiptWindowClosed.selector);
        receipts.recordByAccount(pih, none);

        operator.claimAfterWindow(p.pi, uint256(p.pmHash)); // silence counted as delivery
        assertEq(_tusd8Balance(beans), 2_000_000 - 10_000);
    }

    // ── revoking the mandate revokes the agent ───────────────────────────

    function test_revokedAgentCannotCountIn() public {
        uint256 cafeBefore = _tusd8Balance(account);
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        vm.prank(account);
        registry.revoke(mandateId);

        uint32[] memory ten = _qty(10);
        bytes memory leaked = _receiptSig(agentKey, pih, ten, 1);
        vm.expectRevert(GoodsReceipt.AgentRevoked.selector);
        receipts.record(pih, ten, 1, leaked);

        vm.prank(account);
        receipts.recordByAccount(pih, _qty(0)); // the owner counts in nothing
        vm.warp(p.co.deliverBy + 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(account), cafeBefore, "hold released in full");
        assertEq(_tusd8Balance(beans), 0);
    }

    function test_accountCountInCannotBeOverriddenByTheAgent() public {
        (, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        vm.prank(account);
        receipts.recordByAccount(pih, _qty(8));
        bytes memory sig = _receiptSig(agentKey, pih, _qty(10), 2);
        uint32[] memory ten = _qty(10);
        vm.expectRevert(GoodsReceipt.ReceiptFinal.selector);
        receipts.record(pih, ten, 2, sig);
        assertEq(receipts.receiptOf(pih).value, 1_600_000);
    }

    // ── an arbiter's ruling cannot be raced ──────────────────────────────

    function test_disputeWithArbiterWaitsForTheRuling() public {
        (bytes32 mid, bytes4 pid) = _arbitratedMandate();
        (Presented memory p, bytes32 pih) = _holdUnder(mid, pid, _beansOrder(10, 200_000));
        _dispute(pih, "supplier says 10, we counted 5");

        vm.warp(p.co.deliverBy + 1);
        vm.expectRevert(CheckweighOperator.NotReleasable.selector); // the arbiter still has the window
        operator.releaseUndelivered(p.pi, uint256(p.pmHash));

        _arbiterRules(pih, 5, 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(beans), 1_000_000 - 5_000);
    }

    function test_partialCountInUnderDisputeStaysOpenForTheArbiter() public {
        (bytes32 mid, bytes4 pid) = _arbitratedMandate();
        (Presented memory p, bytes32 pih) = _holdUnder(mid, pid, _beansOrder(10, 200_000));
        _receipt(pih, _qty(5), 1);
        _dispute(pih, "supplier says 7 arrived");

        vm.warp(p.co.deliverBy + 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash)); // pays the 5 counted in, keeps the rest held
        assertFalse(operator.closed(pih));
        (uint120 capturable,) = _held(pih);
        assertEq(capturable, 1_000_000);

        _arbiterRules(pih, 7, 2);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        assertTrue(operator.closed(pih));
        assertEq(_tusd8Balance(beans), 1_400_000 - 7_000);
    }

    function test_unansweredDisputeIsReleasedWhenTheWindowCloses() public {
        (bytes32 mid, bytes4 pid) = _arbitratedMandate();
        uint256 cafeBefore = _tusd8Balance(account);
        (Presented memory p, bytes32 pih) = _holdUnder(mid, pid, _beansOrder(10, 200_000));
        _dispute(pih, "nothing arrived");
        vm.warp(p.co.deliverBy + ACCEPTANCE_WINDOW + 1);
        operator.releaseUndelivered(p.pi, uint256(p.pmHash));
        assertEq(_tusd8Balance(account), cafeBefore);
    }

    // ── fill rate ────────────────────────────────────────────────────────

    function test_unfundedOrderCannotBeClosed() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        (, bytes32 pih) = _present(p); // presented, never held
        _dispute(pih, "nothing arrived");
        vm.warp(p.co.deliverBy + 1);
        vm.expectRevert(CheckweighOperator.NothingToSettle.selector);
        operator.releaseUndelivered(p.pi, uint256(p.pmHash));
        (uint64 orders,,) = operator.fillRecordOf(beansId);
        assertEq(orders, 0);
        (uint64 count,) = _fillRate(beansId);
        assertEq(count, 0, "no reputation entry for an order no money was held for");
    }

    function test_operatorKeepsTheSuppliersFillRecord() public {
        (Presented memory p, bytes32 pih) = _hold(_beansOrder(10, 200_000), beansKey);
        _receipt(pih, _qty(8), 1);
        vm.warp(p.co.deliverBy + 1);
        operator.settleOnReceipt(p.pi, uint256(p.pmHash));
        (uint64 orders, uint96 ordered, uint96 delivered) = operator.fillRecordOf(beansId);
        assertEq(orders, 1);
        assertEq(ordered, 2_000_000);
        assertEq(delivered, 1_600_000);
    }

    // ── helpers ──────────────────────────────────────────────────────────

    function _expectTermRefused(Presented memory p, uint8 field, AuthCaptureEscrow.PaymentInfo memory pi) internal {
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PaymentInfoMismatch.selector, field));
        registry.present(p.pm, p.agentSig, p.co, p.merchantSig, pi);
    }

    function _copy(AuthCaptureEscrow.PaymentInfo memory pi) internal pure returns (AuthCaptureEscrow.PaymentInfo memory c) {
        c = AuthCaptureEscrow.PaymentInfo({
            operator: pi.operator,
            payer: pi.payer,
            receiver: pi.receiver,
            token: pi.token,
            maxAmount: pi.maxAmount,
            preApprovalExpiry: pi.preApprovalExpiry,
            authorizationExpiry: pi.authorizationExpiry,
            refundExpiry: pi.refundExpiry,
            minFeeBps: pi.minFeeBps,
            maxFeeBps: pi.maxFeeBps,
            feeReceiver: pi.feeReceiver,
            salt: pi.salt
        });
    }

    function _withPreApproval(AuthCaptureEscrow.PaymentInfo memory pi, uint48 v)
        internal
        pure
        returns (AuthCaptureEscrow.PaymentInfo memory c)
    {
        c = _copy(pi);
        c.preApprovalExpiry = v;
    }

    function _withAuthExpiry(AuthCaptureEscrow.PaymentInfo memory pi, uint48 v)
        internal
        pure
        returns (AuthCaptureEscrow.PaymentInfo memory c)
    {
        c = _copy(pi);
        c.authorizationExpiry = v;
        c.refundExpiry = v + 7 days;
    }

    function _withFees(AuthCaptureEscrow.PaymentInfo memory pi, uint16 minBps, uint16 maxBps)
        internal
        pure
        returns (AuthCaptureEscrow.PaymentInfo memory c)
    {
        c = _copy(pi);
        c.minFeeBps = minBps;
        c.maxFeeBps = maxBps;
    }

    function _withRefundExpiry(AuthCaptureEscrow.PaymentInfo memory pi, uint48 v)
        internal
        pure
        returns (AuthCaptureEscrow.PaymentInfo memory c)
    {
        c = _copy(pi);
        c.refundExpiry = v;
    }

    function _arbitratedMandate() internal returns (bytes32 mid, bytes4 pid) {
        uint256 arbiterId = _registerMerchant(vm.addr(ARBITER_KEY), "data:application/json,{\"name\":\"Trade Arbiter\"}");
        OpenMandate memory m = _mandate();
        m.arbiterId = arbiterId;
        m.salt = "with arbiter";
        m.account = account;
        vm.prank(account);
        mid = registry.register(m);
        pid = 0x0000ca1f;
        _installPermission(account, pid, address(sessionPolicy), abi.encodePacked(mid), agent);
    }

    function _holdUnder(bytes32 mid, bytes4 pid, Checkout memory co) internal returns (Presented memory p, bytes32 pih) {
        p = _prepare(mid, co, beansKey);
        (, pih) = _present(p);
        operator.authorize(
            p.pi, p.pi.maxAmount, address(collector), _permissionSig(pid, agentKey, account, registry.digestFor(p.pi)),
            beans, address(policy), uint256(p.pmHash)
        );
    }

    function _arbiterRules(bytes32 pih, uint32 bags, uint16 seq) internal {
        uint32[] memory q = _qty(bags);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            ARBITER_KEY,
            receipts.hashTypedData(keccak256(abi.encode(receipts.RECEIPT_TYPEHASH(), pih, keccak256(abi.encodePacked(q)), seq)))
        );
        receipts.record(pih, q, seq, abi.encodePacked(r, s, v));
    }
}
