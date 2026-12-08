// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixture} from "./utils/Fixture.sol";
import {MandateRegistry} from "../src/mandates/MandateRegistry.sol";
import {OpenMandate, Checkout, Line} from "../src/mandates/MandateTypes.sol";
import {AuthCaptureEscrow} from "../src/vendor/commerce-payments/AuthCaptureEscrow.sol";

contract MandateRegistryTest is Fixture {
    bytes32 mandateId;

    function setUp() public {
        _forkAndDeployCore();
        account = makeAddr("cafe-account");
        registry.wire(makeAddr("operator"), makeAddr("policy"), feeReceiver);
        vm.prank(account);
        mandateId = registry.register(_mandate());
    }

    // ── register / revoke ────────────────────────────────────────────────

    function test_registerStoresMandate() public view {
        MandateRegistry.MandateState memory s = registry.mandateOf(mandateId);
        assertEq(s.account, account);
        assertEq(s.agent, agent);
        assertEq(s.budget, 6_000_000);
        assertTrue(registry.isActive(mandateId));
        assertTrue(registry.isPayee(mandateId, beansId));
        assertFalse(registry.isPayee(mandateId, lookalikeId));
        assertEq(registry.lineRule(mandateId, SKU_BEANS).maxQty, 12);
        assertEq(mandateId, registry.hashOpenMandate(_mandate()));
    }

    function test_registerOnlyFromAccount() public {
        OpenMandate memory m = _mandate();
        m.salt = "other";
        vm.expectRevert(MandateRegistry.NotAccount.selector);
        registry.register(m);
    }

    function test_registerRejectsDuplicateSku() public {
        OpenMandate memory m = _mandate();
        m.salt = "dup";
        m.lines[1].sku = SKU_BEANS;
        vm.prank(account);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidMandate.selector, uint8(6)));
        registry.register(m);
    }

    function test_registerRejectsPerOrderAboveBudget() public {
        OpenMandate memory m = _mandate();
        m.salt = "big";
        m.maxPerOrder = m.budget + 1;
        vm.prank(account);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidMandate.selector, uint8(3)));
        registry.register(m);
    }

    function test_revokeOnlyByAccount() public {
        vm.expectRevert(MandateRegistry.NotAccount.selector);
        registry.revoke(mandateId);
        vm.prank(account);
        registry.revoke(mandateId);
        assertFalse(registry.isActive(mandateId));
    }

    // ── present ──────────────────────────────────────────────────────────

    function test_presentApprovesExactDigest() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        (bytes32 pmHash, bytes32 pih) = _present(p);
        assertEq(pmHash, p.pmHash);
        assertEq(pih, escrow.getHash(p.pi));
        assertEq(registry.paymentOfMandate(pmHash), pih);

        AuthCaptureEscrow.PaymentInfo memory agnostic = p.pi;
        agnostic.payer = address(0);
        bytes32 expected = _receiveDigest(
            account, address(collector), p.pi.maxAmount, 0, p.pi.preApprovalExpiry, escrow.getHash(agnostic)
        );
        p.pi.payer = account; // agnostic aliased p.pi
        assertEq(registry.digestFor(p.pi), expected);
        assertEq(registry.approvedMandateOf(account, expected), mandateId);

        MandateRegistry.Closed memory c = registry.closedOf(pih);
        assertEq(c.amount, 2_000_000);
        assertEq(c.merchantId, beansId);
        assertEq(registry.linesOf(pih).length, 1);
    }

    /// @dev Anyone may relay a closed mandate; relaying it again (or first) returns the same payment.
    function test_presentTwiceIsANoOp() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        (bytes32 pmHash, bytes32 pih) = _present(p);
        vm.prank(address(0xBEEF));
        (bytes32 pmHash2, bytes32 pih2) = _present(p);
        assertEq(pmHash2, pmHash);
        assertEq(pih2, pih);
        p.pi.refundExpiry += 1; // any other PaymentInfo for the same closed mandate
        vm.expectRevert(MandateRegistry.AlreadyPresented.selector);
        _present(p);
    }

    /// @dev A replayed cart (or a naive client re-signing after a timeout) cannot open a second hold.
    function test_sameCartCannotBePaidTwice() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        _present(p);
        Presented memory again = _prepare(mandateId, p.co, beansKey);
        again.pm.issuedAt += 60; // a fresh closed mandate for the same cart
        again.pmHash = registry.hashPaymentMandate(again.pm);
        again.agentSig = _sign(agentKey, again.pmHash);
        again.pi = _paymentInfo(again.co, again.pmHash, beans);
        vm.expectRevert(MandateRegistry.CheckoutAlreadyPaid.selector);
        _present(again);
    }

    function test_presentRejectsForeignAgentSignature() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        p.agentSig = _sign(0xBAD, p.pmHash);
        vm.expectRevert(MandateRegistry.BadAgentSig.selector);
        _present(p);
    }

    function test_presentRejectsUnsignedCart() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        p.merchantSig = _sign(dairyKey, registry.hashCheckout(p.co));
        vm.expectRevert(MandateRegistry.BadMerchantSig.selector);
        _present(p);
    }

    function test_presentRejectsLookalikeMerchant() public {
        Checkout memory co = _beansOrder(10, 200_000);
        co.merchantId = lookalikeId;
        Presented memory p = _prepare(mandateId, co, lookalikeKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PayeeNotAllowed.selector, lookalikeId));
        _present(p);
    }

    function test_presentRejectsSubstitution() public {
        Line[] memory lines = new Line[](1);
        lines[0] = _line(SKU_DECAF, 10, 200_000);
        Presented memory p = _prepare(mandateId, _checkout(beansId, lines, "ORD-SUB"), beansKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.LineNotAllowed.selector, SKU_DECAF));
        _present(p);
    }

    function test_presentRejectsQuantityInflation() public {
        Presented memory p = _prepare(mandateId, _beansOrder(13, 200_000), beansKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.QtyExceeded.selector, SKU_BEANS));
        _present(p);
    }

    function test_presentRejectsPriceCreep() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 230_000), beansKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.UnitPriceExceeded.selector, SKU_BEANS));
        _present(p);
    }

    function test_presentRejectsWrongTotal() public {
        Checkout memory co = _beansOrder(10, 200_000);
        co.total += 1;
        Presented memory p = _prepare(mandateId, co, beansKey);
        vm.expectRevert(MandateRegistry.TotalMismatch.selector);
        _present(p);
    }

    function test_presentRejectsUnsortedLines() public {
        Line[] memory lines = new Line[](2);
        lines[0] = _line(SKU_OAT, 2, 50_000);
        lines[1] = _line(SKU_CUPS, 2, 40_000);
        Presented memory p = _prepare(mandateId, _checkout(beansId, lines, "ORD-UNSORTED"), beansKey);
        vm.expectRevert(MandateRegistry.LinesNotSorted.selector);
        _present(p);
    }

    function test_presentRejectsOverPerOrder() public {
        Line[] memory lines = new Line[](2);
        lines[0] = _line(SKU_BEANS, 12, 220_000); // 2.64
        lines[1] = _line(SKU_OAT, 24, 60_000); // 1.44 → 4.08 > 3.00
        Presented memory p = _prepare(mandateId, _checkout(beansId, lines, "ORD-BIG"), beansKey);
        vm.expectRevert(MandateRegistry.OverPerOrder.selector);
        _present(p);
    }

    function test_presentRejectsExpiredCart() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        vm.warp(block.timestamp + 2 hours);
        vm.expectRevert(MandateRegistry.CheckoutExpired.selector);
        _present(p);
    }

    function test_presentRejectsAmountMismatch() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        p.pm.amount += 1;
        p.agentSig = _sign(agentKey, registry.hashPaymentMandate(p.pm));
        vm.expectRevert(MandateRegistry.MandateMismatch.selector);
        _present(p);
    }

    function test_presentRejectsRedirectedReceiver() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        p.pi.receiver = makeAddr("thief");
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PaymentInfoMismatch.selector, uint8(2)));
        _present(p);
    }

    function test_presentRejectsFeeAboveCap() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        p.pi.maxFeeBps = 51;
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PaymentInfoMismatch.selector, uint8(7)));
        _present(p);
    }

    function test_presentRejectsUnboundSalt() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        p.pi.salt = 42;
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PaymentInfoMismatch.selector, uint8(9)));
        _present(p);
    }

    function test_revokedMandateCannotPresent() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        vm.prank(account);
        registry.revoke(mandateId);
        vm.expectRevert(MandateRegistry.MandateInactive.selector);
        _present(p);
    }

    function test_expiredMandateCannotPresent() public {
        vm.warp(block.timestamp + 31 days);
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        vm.expectRevert(MandateRegistry.MandateInactive.selector);
        _present(p);
    }

    /// @dev Golden vectors for the TypeScript SDK: struct hashes and typed-data digests.
    function test_writeGoldenVectors() public {
        Presented memory p = _prepare(mandateId, _beansOrder(10, 200_000), beansKey);
        string memory o = "vectors";
        vm.serializeAddress(o, "registry", address(registry));
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeBytes32(o, "domainDigestOfZero", registry.hashTypedData(bytes32(0)));
        vm.serializeBytes32(o, "mandateId", mandateId);
        vm.serializeBytes32(o, "checkoutHash", registry.hashCheckout(p.co));
        vm.serializeBytes32(o, "paymentMandateHash", p.pmHash);
        vm.serializeUint(o, "saltForBeans", p.pi.salt);
        vm.serializeBytes32(o, "paymentInfoHash", escrow.getHash(p.pi));
        string memory json = vm.serializeBytes32(o, "fundingDigest", registry.digestFor(p.pi));
        vm.writeJson(json, "./test/vectors/mandate_hashes.json");
    }
}
