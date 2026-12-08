// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "solady/utils/EIP712.sol";
import {SignatureCheckerLib} from "solady/utils/SignatureCheckerLib.sol";
import {AuthCaptureEscrow} from "../vendor/commerce-payments/AuthCaptureEscrow.sol";
import {IAgentIdentity} from "../identity/IAgentIdentity.sol";
import {X402Binding} from "../x402/X402Binding.sol";
import {OpenMandate, Checkout, PaymentMandate, Line, LineRule, MandateHash} from "./MandateTypes.sol";

interface IERC3009Domain {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @title MandateRegistry
/// @notice Holds the owner's open AP2 mandates and checks every closed one against them.
///         A closed mandate that passes is turned into exactly one approved token digest:
///         the agent's session key can sign that payment and nothing else.
contract MandateRegistry is EIP712 {
    using MandateHash for OpenMandate;
    using MandateHash for Checkout;
    using MandateHash for PaymentMandate;

    /// @notice Protocol fee on every capture, fixed: PaymentInfo.minFeeBps = maxFeeBps = FEE_BPS.
    uint16 public constant FEE_BPS = 50;
    /// @notice Longest a cart may set its delivery date ahead of the time it is presented.
    uint32 public constant MAX_LEAD = 30 days;
    /// @notice Longest acceptance window an open mandate may set.
    uint32 public constant MAX_ACCEPTANCE_WINDOW = 30 days;
    /// @notice After the acceptance window, how long the supplier still has to capture (PaymentInfo.authorizationExpiry).
    uint32 public constant CAPTURE_GRACE = 2 days;
    /// @notice After the capture deadline, how long refunds stay possible (PaymentInfo.refundExpiry).
    uint32 public constant REFUND_WINDOW = 7 days;
    bytes32 internal constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH =
        keccak256("ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)");

    struct MandateState {
        address account;
        address agent;
        uint96 maxPerOrder;
        uint96 budget;
        uint32 period;
        uint16 maxOrdersPerPeriod;
        uint48 notBefore;
        uint48 expiresAt;
        uint32 acceptanceWindow;
        bool revoked;
        bool exists;
        uint256 arbiterId;
    }

    struct RuleState {
        uint32 maxQty;
        uint96 maxUnitPrice;
        bool exists;
    }

    struct Closed {
        bytes32 mandateId;
        bytes32 paymentMandateHash;
        bytes32 checkoutHash;
        uint256 merchantId;
        uint96 amount;
        uint48 deliverBy;
        bool exists;
    }

    AuthCaptureEscrow public immutable ESCROW;
    address public immutable COLLECTOR;
    address public immutable TOKEN;
    IAgentIdentity public immutable IDENTITY;
    address private immutable WIRER;

    address public operator;
    address public policy;
    address public feeReceiver;

    mapping(bytes32 mandateId => MandateState) internal _mandates;
    mapping(bytes32 mandateId => mapping(uint256 merchantId => bool)) public isPayee;
    mapping(bytes32 mandateId => mapping(bytes32 sku => RuleState)) internal _rules;
    mapping(bytes32 paymentInfoHash => Closed) internal _closed;
    mapping(bytes32 paymentInfoHash => Line[]) internal _lines;
    mapping(bytes32 paymentMandateHash => bytes32 paymentInfoHash) public paymentOfMandate;
    /// @dev a merchant-signed cart can be paid once per paying account, whatever mandate signature comes with it
    ///      (keyed by payer so nobody else can burn a cart by presenting it under their own mandate first)
    mapping(address payer => mapping(bytes32 checkoutHash => bytes32 paymentInfoHash)) public paymentOfCheckout;
    mapping(address account => mapping(bytes32 digest => bytes32 mandateId)) public approvedMandateOf;

    event Wired(address operator, address policy, address feeReceiver);
    event MandateRegistered(bytes32 indexed mandateId, address indexed account, address indexed agent, uint48 expiresAt);
    event MandateRevoked(bytes32 indexed mandateId, address indexed account);
    event PaymentMandatePresented(
        bytes32 indexed paymentMandateHash,
        bytes32 indexed mandateId,
        bytes32 indexed paymentInfoHash,
        uint256 merchantId,
        uint96 amount,
        bytes32 checkoutHash,
        bytes32 orderRef
    );

    error AlreadyWired();
    error NotAccount();
    error InvalidMandate(uint8 reason);
    error MandateExists();
    error MandateInactive();
    error BadAgentSig();
    error BadMerchantSig();
    error UnknownMerchant();
    error PayeeNotAllowed(uint256 merchantId);
    error LinesNotSorted();
    error LineNotAllowed(bytes32 sku);
    error QtyExceeded(bytes32 sku);
    error UnitPriceExceeded(bytes32 sku);
    error TotalMismatch();
    error OverPerOrder();
    error CheckoutExpired();
    error DeliveryTooFar();
    error MandateMismatch();
    error PaymentInfoMismatch(uint8 field);
    error AlreadyPresented();
    error CheckoutAlreadyPaid();

    constructor(AuthCaptureEscrow escrow, address collector3009, address token, IAgentIdentity identity) {
        ESCROW = escrow;
        COLLECTOR = collector3009;
        TOKEN = token;
        IDENTITY = identity;
        WIRER = msg.sender;
    }

    /// @notice One-time wiring of the contracts that are deployed after the registry.
    function wire(address operator_, address policy_, address feeReceiver_) external {
        if (msg.sender != WIRER || operator != address(0)) revert AlreadyWired();
        operator = operator_;
        policy = policy_;
        feeReceiver = feeReceiver_;
        emit Wired(operator_, policy_, feeReceiver_);
    }

    function _domainNameAndVersion() internal pure override returns (string memory, string memory) {
        return ("Checkweigh", "1");
    }

    // ── open mandates ────────────────────────────────────────────────────

    /// @notice Register an open mandate. Must come from the paying account itself
    ///         (for Checkweigh accounts: an owner user operation, hybrid-signed).
    function register(OpenMandate calldata m) external returns (bytes32 mandateId) {
        if (msg.sender != m.account) revert NotAccount();
        if (m.agent == address(0)) revert InvalidMandate(0);
        if (m.payees.length == 0) revert InvalidMandate(1);
        if (m.lines.length == 0) revert InvalidMandate(2);
        if (m.maxPerOrder == 0 || m.maxPerOrder > m.budget) revert InvalidMandate(3);
        if (m.period == 0 || m.maxOrdersPerPeriod == 0) revert InvalidMandate(4);
        if (m.expiresAt <= block.timestamp || m.notBefore >= m.expiresAt) revert InvalidMandate(5);
        if (m.acceptanceWindow == 0 || m.acceptanceWindow > MAX_ACCEPTANCE_WINDOW) revert InvalidMandate(7);

        mandateId = m.hash();
        if (_mandates[mandateId].exists) revert MandateExists();

        _mandates[mandateId] = MandateState({
            account: m.account,
            agent: m.agent,
            maxPerOrder: m.maxPerOrder,
            budget: m.budget,
            period: m.period,
            maxOrdersPerPeriod: m.maxOrdersPerPeriod,
            notBefore: m.notBefore,
            expiresAt: m.expiresAt,
            acceptanceWindow: m.acceptanceWindow,
            revoked: false,
            exists: true,
            arbiterId: m.arbiterId
        });
        for (uint256 i; i < m.payees.length; ++i) {
            isPayee[mandateId][m.payees[i]] = true;
        }
        for (uint256 i; i < m.lines.length; ++i) {
            LineRule calldata r = m.lines[i];
            if (_rules[mandateId][r.sku].exists || r.maxQty == 0) revert InvalidMandate(6);
            _rules[mandateId][r.sku] = RuleState({maxQty: r.maxQty, maxUnitPrice: r.maxUnitPrice, exists: true});
        }
        emit MandateRegistered(mandateId, m.account, m.agent, m.expiresAt);
    }

    /// @notice Revoke a mandate. Takes effect for every payment not yet presented.
    function revoke(bytes32 mandateId) external {
        MandateState storage s = _mandates[mandateId];
        if (!s.exists || msg.sender != s.account) revert NotAccount();
        s.revoked = true;
        emit MandateRevoked(mandateId, msg.sender);
    }

    function isActive(bytes32 mandateId) public view returns (bool) {
        MandateState storage s = _mandates[mandateId];
        return s.exists && !s.revoked && block.timestamp >= s.notBefore && block.timestamp < s.expiresAt;
    }

    function mandateOf(bytes32 mandateId) external view returns (MandateState memory) {
        return _mandates[mandateId];
    }

    function lineRule(bytes32 mandateId, bytes32 sku) external view returns (RuleState memory) {
        return _rules[mandateId][sku];
    }

    // ── closed mandates ──────────────────────────────────────────────────

    /// @notice Check a closed payment mandate (agent-signed) and the checkout it binds (merchant-signed)
    ///         against the open mandate, then approve the exact token authorization that funds the hold.
    ///         Every PaymentInfo field is fixed by the mandate, the cart and this deployment (see `paymentInfoFor`),
    ///         so presenting the same closed mandate again, by anyone, is a no-op that returns the same payment.
    function present(
        PaymentMandate calldata pm,
        bytes calldata agentSig,
        Checkout calldata co,
        bytes calldata merchantSig,
        AuthCaptureEscrow.PaymentInfo calldata pi
    ) external returns (bytes32 paymentMandateHash, bytes32 paymentInfoHash) {
        MandateState storage ms = _mandates[pm.mandateId];
        if (!isActive(pm.mandateId)) revert MandateInactive();

        paymentMandateHash = pm.hash();
        bytes32 existing = paymentOfMandate[paymentMandateHash];
        if (existing != bytes32(0)) {
            if (existing == ESCROW.getHash(pi)) return (paymentMandateHash, existing);
            revert AlreadyPresented();
        }
        if (!SignatureCheckerLib.isValidSignatureNowCalldata(ms.agent, _hashTypedData(paymentMandateHash), agentSig)) {
            revert BadAgentSig();
        }

        bytes32 checkoutHash = co.hash();
        if (pm.checkoutHash != checkoutHash || pm.payeeId != co.merchantId || pm.amount != co.total) {
            revert MandateMismatch();
        }
        if (paymentOfCheckout[ms.account][checkoutHash] != bytes32(0)) revert CheckoutAlreadyPaid();
        if (!isPayee[pm.mandateId][co.merchantId]) revert PayeeNotAllowed(co.merchantId);
        address merchant = IDENTITY.getAgentWallet(co.merchantId);
        if (merchant == address(0)) revert UnknownMerchant();
        if (!SignatureCheckerLib.isValidSignatureNowCalldata(merchant, _hashTypedData(checkoutHash), merchantSig)) {
            revert BadMerchantSig();
        }
        if (co.expiresAt <= block.timestamp || co.deliverBy <= block.timestamp) revert CheckoutExpired();
        if (co.deliverBy > block.timestamp + MAX_LEAD) revert DeliveryTooFar();

        _checkLines(pm.mandateId, co);
        if (co.total > ms.maxPerOrder) revert OverPerOrder();

        _checkPaymentInfo(ms, co, pi, merchant, paymentMandateHash);

        paymentInfoHash = ESCROW.getHash(pi);
        _closed[paymentInfoHash] = Closed({
            mandateId: pm.mandateId,
            paymentMandateHash: paymentMandateHash,
            checkoutHash: checkoutHash,
            merchantId: co.merchantId,
            amount: co.total,
            deliverBy: co.deliverBy,
            exists: true
        });
        Line[] storage lines = _lines[paymentInfoHash];
        for (uint256 i; i < co.lines.length; ++i) {
            lines.push(co.lines[i]);
        }
        paymentOfMandate[paymentMandateHash] = paymentInfoHash;
        paymentOfCheckout[ms.account][checkoutHash] = paymentInfoHash;
        approvedMandateOf[pi.payer][digestFor(pi)] = pm.mandateId;

        emit PaymentMandatePresented(
            paymentMandateHash, pm.mandateId, paymentInfoHash, co.merchantId, co.total, checkoutHash, co.orderRef
        );
    }

    function _checkLines(bytes32 mandateId, Checkout calldata co) internal view {
        uint256 total;
        bytes32 prev;
        for (uint256 i; i < co.lines.length; ++i) {
            Line calldata l = co.lines[i];
            if (i > 0 && l.sku <= prev) revert LinesNotSorted();
            prev = l.sku;
            RuleState storage r = _rules[mandateId][l.sku];
            if (!r.exists) revert LineNotAllowed(l.sku);
            if (l.qty == 0 || l.qty > r.maxQty) revert QtyExceeded(l.sku);
            if (l.unitPrice > r.maxUnitPrice) revert UnitPriceExceeded(l.sku);
            total += uint256(l.qty) * l.unitPrice;
        }
        if (co.lines.length == 0 || total != co.total) revert TotalMismatch();
    }

    function _checkPaymentInfo(
        MandateState storage ms,
        Checkout calldata co,
        AuthCaptureEscrow.PaymentInfo calldata pi,
        address merchant,
        bytes32 paymentMandateHash
    ) internal view {
        if (pi.operator != operator) revert PaymentInfoMismatch(0);
        if (pi.payer != ms.account) revert PaymentInfoMismatch(1);
        if (pi.receiver != merchant) revert PaymentInfoMismatch(2);
        if (pi.token != TOKEN) revert PaymentInfoMismatch(3);
        if (pi.maxAmount != co.total) revert PaymentInfoMismatch(4);
        if (pi.preApprovalExpiry != co.expiresAt) revert PaymentInfoMismatch(5);
        uint256 captureBy = _captureDeadline(ms, co);
        if (pi.authorizationExpiry != captureBy) revert PaymentInfoMismatch(6);
        if (pi.minFeeBps != FEE_BPS || pi.maxFeeBps != FEE_BPS) revert PaymentInfoMismatch(7);
        if (pi.feeReceiver != feeReceiver) revert PaymentInfoMismatch(8);
        if (pi.salt != X402Binding.salt(merchant, policy, uint256(paymentMandateHash))) revert PaymentInfoMismatch(9);
        if (pi.refundExpiry != captureBy + REFUND_WINDOW) revert PaymentInfoMismatch(10);
    }

    /// @dev the supplier may capture until the acceptance window has closed plus a grace period
    function _captureDeadline(MandateState storage ms, Checkout calldata co) internal view returns (uint256) {
        return uint256(co.deliverBy) + ms.acceptanceWindow + CAPTURE_GRACE;
    }

    // ── views ────────────────────────────────────────────────────────────

    /// @notice The only PaymentInfo `present` accepts for this mandate, cart and closed mandate.
    function paymentInfoFor(bytes32 mandateId, Checkout calldata co, bytes32 paymentMandateHash)
        external
        view
        returns (AuthCaptureEscrow.PaymentInfo memory pi)
    {
        MandateState storage ms = _mandates[mandateId];
        address merchant = IDENTITY.getAgentWallet(co.merchantId);
        uint256 captureBy = _captureDeadline(ms, co);
        pi = AuthCaptureEscrow.PaymentInfo({
            operator: operator,
            payer: ms.account,
            receiver: merchant,
            token: TOKEN,
            maxAmount: uint120(co.total),
            preApprovalExpiry: co.expiresAt,
            authorizationExpiry: uint48(captureBy),
            refundExpiry: uint48(captureBy + REFUND_WINDOW),
            minFeeBps: FEE_BPS,
            maxFeeBps: FEE_BPS,
            feeReceiver: feeReceiver,
            salt: X402Binding.salt(merchant, policy, uint256(paymentMandateHash))
        });
    }

    /// @notice The EIP-3009 ReceiveWithAuthorization digest the payer signs to fund this hold.
    function digestFor(AuthCaptureEscrow.PaymentInfo calldata pi) public view returns (bytes32) {
        AuthCaptureEscrow.PaymentInfo memory agnostic = pi;
        agnostic.payer = address(0);
        bytes32 nonce = ESCROW.getHash(agnostic);
        return keccak256(
            abi.encodePacked(
                "\x19\x01",
                IERC3009Domain(pi.token).DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
                        pi.payer,
                        COLLECTOR,
                        uint256(pi.maxAmount),
                        uint256(0),
                        uint256(pi.preApprovalExpiry),
                        nonce
                    )
                )
            )
        );
    }

    function closedOf(bytes32 paymentInfoHash) external view returns (Closed memory) {
        return _closed[paymentInfoHash];
    }

    function linesOf(bytes32 paymentInfoHash) external view returns (Line[] memory) {
        return _lines[paymentInfoHash];
    }

    /// @notice PaymentInfo.salt for a merchant and closed mandate (x402 salt binding with this deployment's policy).
    function saltFor(address merchant, bytes32 paymentMandateHash) external view returns (uint256) {
        return X402Binding.salt(merchant, policy, uint256(paymentMandateHash));
    }

    /// @notice EIP-712 digest for a struct hash in the Checkweigh domain (agent and merchant signatures).
    function hashTypedData(bytes32 structHash) external view returns (bytes32) {
        return _hashTypedData(structHash);
    }

    function hashOpenMandate(OpenMandate calldata m) external pure returns (bytes32) {
        return m.hash();
    }

    function hashCheckout(Checkout calldata c) external pure returns (bytes32) {
        return c.hash();
    }

    function hashPaymentMandate(PaymentMandate calldata p) external pure returns (bytes32) {
        return p.hash();
    }
}
