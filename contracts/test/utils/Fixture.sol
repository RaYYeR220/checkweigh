// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {KernelHelper} from "./KernelHelper.sol";
import {Aevum} from "./Aevum.sol";
import {AuthCaptureEscrow} from "../../src/vendor/commerce-payments/AuthCaptureEscrow.sol";
import {ERC3009PaymentCollector} from "../../src/vendor/commerce-payments/collectors/ERC3009PaymentCollector.sol";
import {MandateRegistry} from "../../src/mandates/MandateRegistry.sol";
import {OpenMandate, Checkout, PaymentMandate, Line, LineRule} from "../../src/mandates/MandateTypes.sol";
import {IAgentIdentity} from "../../src/identity/IAgentIdentity.sol";

/// @notice The café scenario: one owner account, one purchasing agent, three suppliers on QDay AgentIdentity.
abstract contract Fixture is KernelHelper {
    uint32 internal constant ACCEPTANCE_WINDOW = 1 days;
    bytes32 internal constant SKU_BEANS = "beans-house-blend-1kg";
    bytes32 internal constant SKU_CUPS = "cups-12oz-sleeve50";
    bytes32 internal constant SKU_OAT = "oat-milk-barista-1l";
    bytes32 internal constant SKU_DECAF = "beans-decaf-1kg";

    IAgentIdentity internal identity = IAgentIdentity(Aevum.AGENT_IDENTITY);
    AuthCaptureEscrow internal escrow;
    ERC3009PaymentCollector internal collector;
    MandateRegistry internal registry;

    address internal feeReceiver = makeAddr("checkweigh-fees");
    uint256 internal agentKey = 0xA6E47;
    address internal agent;
    uint256 internal beansKey = 0xBEA25;
    address internal beans;
    uint256 internal beansId;
    uint256 internal dairyKey = 0xDA121;
    address internal dairy;
    uint256 internal dairyId;
    uint256 internal lookalikeKey = 0x100C;
    address internal lookalike;
    uint256 internal lookalikeId;

    /// @dev the paying account; plain address in registry unit tests, a Kernel account in integration tests
    address internal account;

    function _forkAndDeployCore() internal {
        vm.createSelectFork("aevum", Aevum.FORK_BLOCK);
        escrow = new AuthCaptureEscrow();
        collector = new ERC3009PaymentCollector(address(escrow), Aevum.MULTICALL3);
        registry = new MandateRegistry(escrow, address(collector), Aevum.TUSD8, identity);
        agent = vm.addr(agentKey);
        beans = vm.addr(beansKey);
        dairy = vm.addr(dairyKey);
        lookalike = vm.addr(lookalikeKey);
        beansId = _registerMerchant(beans, "data:application/json,{\"name\":\"Harbour Roast\"}");
        dairyId = _registerMerchant(dairy, "data:application/json,{\"name\":\"Kowloon Dairy Co\"}");
        lookalikeId = _registerMerchant(lookalike, "data:application/json,{\"name\":\"Harbor Roast\"}");
    }

    function _registerMerchant(address wallet, string memory uri) internal returns (uint256 id) {
        vm.prank(wallet);
        id = identity.register(uri);
    }

    function _mandate() internal view returns (OpenMandate memory m) {
        uint256[] memory payees = new uint256[](2);
        payees[0] = beansId;
        payees[1] = dairyId;
        LineRule[] memory rules = new LineRule[](3);
        rules[0] = LineRule({sku: SKU_BEANS, maxQty: 12, maxUnitPrice: 220_000});
        rules[1] = LineRule({sku: SKU_CUPS, maxQty: 20, maxUnitPrice: 50_000});
        rules[2] = LineRule({sku: SKU_OAT, maxQty: 24, maxUnitPrice: 60_000});
        m = OpenMandate({
            account: account,
            agent: agent,
            payees: payees,
            lines: rules,
            maxPerOrder: 3_000_000,
            budget: 6_000_000,
            period: 7 days,
            maxOrdersPerPeriod: 5,
            notBefore: uint48(block.timestamp),
            expiresAt: uint48(block.timestamp + 30 days),
            acceptanceWindow: ACCEPTANCE_WINDOW,
            arbiterId: 0,
            salt: keccak256("cafe mandate 1")
        });
    }

    function _line(bytes32 sku, uint32 qty, uint96 unitPrice) internal pure returns (Line memory) {
        return Line({sku: sku, qty: qty, unitPrice: unitPrice});
    }

    function _beansOrder(uint32 bags, uint96 unitPrice) internal view returns (Checkout memory co) {
        Line[] memory lines = new Line[](1);
        lines[0] = _line(SKU_BEANS, bags, unitPrice);
        co = _checkout(beansId, lines, "ORD-HR-0001");
    }

    function _checkout(uint256 merchantId, Line[] memory lines, bytes32 orderRef) internal view returns (Checkout memory co) {
        uint96 total;
        for (uint256 i; i < lines.length; ++i) {
            total += uint96(lines[i].qty) * lines[i].unitPrice;
        }
        co = Checkout({
            merchantId: merchantId,
            orderRef: orderRef,
            lines: lines,
            total: total,
            deliverBy: uint48(block.timestamp + 1 days),
            expiresAt: uint48(block.timestamp + 1 hours)
        });
    }

    function _paymentMandate(bytes32 mandateId, Checkout memory co) internal view returns (PaymentMandate memory) {
        return PaymentMandate({
            mandateId: mandateId,
            checkoutHash: registry.hashCheckout(co),
            payeeId: co.merchantId,
            amount: co.total,
            issuedAt: uint48(block.timestamp)
        });
    }

    function _paymentInfo(Checkout memory co, bytes32 pmHash, address merchant)
        internal
        view
        returns (AuthCaptureEscrow.PaymentInfo memory)
    {
        // the only PaymentInfo the registry accepts: every field follows from the cart and the mandate
        uint48 authExpiry = uint48(co.deliverBy + ACCEPTANCE_WINDOW + 2 days);
        return AuthCaptureEscrow.PaymentInfo({
            operator: registry.operator(),
            payer: account,
            receiver: merchant,
            token: Aevum.TUSD8,
            maxAmount: uint120(co.total),
            preApprovalExpiry: co.expiresAt,
            authorizationExpiry: authExpiry,
            refundExpiry: authExpiry + 7 days,
            minFeeBps: 50,
            maxFeeBps: 50,
            feeReceiver: feeReceiver,
            salt: registry.saltFor(merchant, pmHash)
        });
    }

    function _sign(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, registry.hashTypedData(structHash));
        return abi.encodePacked(r, s, v);
    }

    /// @dev Everything a facilitator needs to call `present` for a checkout.
    struct Presented {
        PaymentMandate pm;
        bytes agentSig;
        Checkout co;
        bytes merchantSig;
        AuthCaptureEscrow.PaymentInfo pi;
        bytes32 pmHash;
    }

    function _prepare(bytes32 mandateId, Checkout memory co, uint256 merchantKey) internal view returns (Presented memory p) {
        p.co = co;
        p.pm = _paymentMandate(mandateId, co);
        p.pmHash = registry.hashPaymentMandate(p.pm);
        p.agentSig = _sign(agentKey, p.pmHash);
        p.merchantSig = _sign(merchantKey, registry.hashCheckout(co));
        p.pi = _paymentInfo(co, p.pmHash, vm.addr(merchantKey));
    }

    function _present(Presented memory p) internal returns (bytes32 pmHash, bytes32 pih) {
        return registry.present(p.pm, p.agentSig, p.co, p.merchantSig, p.pi);
    }
}
