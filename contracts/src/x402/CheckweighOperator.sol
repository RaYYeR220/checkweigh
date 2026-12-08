// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "solady/utils/EIP712.sol";
import {SignatureCheckerLib} from "solady/utils/SignatureCheckerLib.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {AuthCaptureEscrow} from "../vendor/commerce-payments/AuthCaptureEscrow.sol";
import {ReputationRegistry} from "../vendor/erc8004/ReputationRegistry.sol";
import {MandateRegistry} from "../mandates/MandateRegistry.sol";
import {GoodsReceipt} from "../receipts/GoodsReceipt.sol";
import {CheckweighPolicy} from "./CheckweighPolicy.sol";
import {X402Binding} from "./X402Binding.sol";

/// @title CheckweighOperator
/// @notice x402 `auth-capture` operator of type "policy" (the x402 spec's reserved operator type): the operator
///         contract, not the facilitator, gates the escrow. Every relayed call re-checks the payment's salt
///         binding, the receiver authorizer's EIP-712 consent and the expected escrow balances on-chain, then asks
///         the bound policy contract whether the operation is allowed.
///
///         Out-of-band settlement (permissionless, rules fixed by the policy the payer signed):
///         - settleOnReceipt: capture what was counted in, release the rest once the order is closed;
///         - releaseUndelivered: release the whole hold when the buyer disputed and nothing was counted in;
///         - claimAfterWindow: the supplier takes the hold when the buyer stayed silent past the acceptance window.
///         While a dispute is open and the mandate names an arbiter, nothing closes before the acceptance window
///         ends, so the arbiter's ruling cannot be raced. Each final settlement of a funded hold records the
///         supplier's fill rate here and in the ERC-8004 reputation registry.
contract CheckweighOperator is EIP712, ReentrancyGuard {
    struct ExpectedBalances {
        uint256 capturableAmount;
        uint256 refundableAmount;
    }

    bytes32 public constant CHARGE_TYPEHASH = keccak256(
        "Charge(bytes32 paymentInfoHash,uint256 amount,address tokenCollector,bytes32 collectorDataHash,uint256 feeAmount,address feeReceiver)"
    );
    bytes32 public constant CAPTURE_TYPEHASH = keccak256(
        "Capture(bytes32 paymentInfoHash,uint256 amount,uint256 feeAmount,address feeReceiver,uint256 expectedCapturableAmount,uint256 expectedRefundableAmount)"
    );
    bytes32 public constant VOID_TYPEHASH = keccak256("Void(bytes32 paymentInfoHash)");

    AuthCaptureEscrow public immutable ESCROW;
    MandateRegistry public immutable REGISTRY;
    GoodsReceipt public immutable RECEIPTS;
    CheckweighPolicy public immutable POLICY;
    ReputationRegistry public immutable REPUTATION;

    struct FillRecord {
        uint64 orders;
        uint96 ordered;
        uint96 delivered;
    }

    mapping(bytes32 paymentInfoHash => bool) public closed;
    /// @notice settled orders per supplier (ERC-8004 agentId): the fill-rate record kept by the operator itself
    mapping(uint256 merchantId => FillRecord) public fillRecordOf;

    event Held(bytes32 indexed paymentInfoHash, address indexed payer, address indexed receiver, uint256 amount);
    event Captured(bytes32 indexed paymentInfoHash, uint256 amount, uint256 feeAmount);
    event Released(bytes32 indexed paymentInfoHash, uint256 amount);
    event Closed(bytes32 indexed paymentInfoHash, uint256 capturedTotal, uint256 orderTotal, uint8 fillRate);

    // typed errors from the x402 spec (decoded by facilitators from reverted simulations)
    error WrongOperator();
    error SaltMismatch();
    error ZeroAuthorizer();
    error InvalidSignature();
    error UnexpectedPaymentState();
    error InvalidPolicy();
    error AuthorizationDenied();
    // out-of-band settlement
    error NothingToSettle();
    error NotReleasable();
    error NotClaimable();
    error AlreadyClosed();

    constructor(
        AuthCaptureEscrow escrow,
        MandateRegistry registry,
        GoodsReceipt receipts,
        CheckweighPolicy policy,
        ReputationRegistry reputation
    ) {
        ESCROW = escrow;
        REGISTRY = registry;
        RECEIPTS = receipts;
        POLICY = policy;
        REPUTATION = reputation;
    }

    function _domainNameAndVersion() internal pure override returns (string memory, string memory) {
        return ("x402 Auth Capture Operator", "1");
    }

    // ── spec ABI: collect ────────────────────────────────────────────────

    function authorize(
        AuthCaptureEscrow.PaymentInfo calldata paymentInfo,
        uint256 amount,
        address tokenCollector,
        bytes calldata collectorData,
        address authorizer,
        address policy,
        uint256 saltNonce
    ) external nonReentrant {
        bytes32 pih = _checkBinding(paymentInfo, authorizer, policy, saltNonce);
        if (!POLICY.authorizeAuthorization(paymentInfo, amount, abi.encode(saltNonce))) revert AuthorizationDenied();
        ESCROW.authorize(paymentInfo, amount, tokenCollector, collectorData);
        POLICY.onAuthorize(paymentInfo);
        emit Held(pih, paymentInfo.payer, paymentInfo.receiver, amount);
    }

    function charge(
        AuthCaptureEscrow.PaymentInfo calldata paymentInfo,
        uint256 amount,
        address tokenCollector,
        bytes calldata collectorData,
        uint256 feeAmount,
        address feeReceiver,
        address authorizer,
        address policy,
        uint256 saltNonce,
        bytes calldata authorizerSignature
    ) external nonReentrant {
        bytes32 pih = _checkBinding(paymentInfo, authorizer, policy, saltNonce);
        _checkSignature(
            authorizer,
            keccak256(
                abi.encode(CHARGE_TYPEHASH, pih, amount, tokenCollector, keccak256(collectorData), feeAmount, feeReceiver)
            ),
            authorizerSignature
        );
        if (!POLICY.authorizeCharge(paymentInfo, amount, feeAmount, feeReceiver, abi.encode(saltNonce))) {
            revert AuthorizationDenied();
        }
        ESCROW.charge(paymentInfo, amount, tokenCollector, collectorData, feeAmount, feeReceiver);
    }

    // ── spec ABI: lifecycle ──────────────────────────────────────────────

    function capture(
        AuthCaptureEscrow.PaymentInfo calldata paymentInfo,
        uint256 amount,
        uint256 feeAmount,
        address feeReceiver,
        address authorizer,
        address policy,
        uint256 saltNonce,
        ExpectedBalances calldata expected,
        bytes calldata authorizerSignature
    ) external nonReentrant {
        bytes32 pih = _checkBinding(paymentInfo, authorizer, policy, saltNonce);
        _checkSignature(
            authorizer,
            keccak256(
                abi.encode(
                    CAPTURE_TYPEHASH,
                    pih,
                    amount,
                    feeAmount,
                    feeReceiver,
                    expected.capturableAmount,
                    expected.refundableAmount
                )
            ),
            authorizerSignature
        );
        if (!POLICY.authorizeCapture(paymentInfo, amount, feeAmount, feeReceiver, abi.encode(saltNonce))) {
            revert AuthorizationDenied();
        }
        _checkExpectedBalances(pih, expected);
        ESCROW.capture(paymentInfo, amount, feeAmount, feeReceiver);
        emit Captured(pih, amount, feeAmount);
    }

    function void(
        AuthCaptureEscrow.PaymentInfo calldata paymentInfo,
        address authorizer,
        address policy,
        uint256 saltNonce,
        bytes calldata authorizerSignature
    ) external nonReentrant {
        bytes32 pih = _checkBinding(paymentInfo, authorizer, policy, saltNonce);
        _checkSignature(authorizer, keccak256(abi.encode(VOID_TYPEHASH, pih)), authorizerSignature);
        if (!POLICY.authorizeVoid(paymentInfo, abi.encode(saltNonce))) revert AuthorizationDenied();
        _releaseAndClose(paymentInfo, pih);
    }

    // ── out-of-band settlement ───────────────────────────────────────────

    /// @notice Pay the supplier for what was counted in. Once the order is complete, or its delivery date has
    ///         passed, the rest of the hold goes back to the buyer in the same transaction.
    function settleOnReceipt(AuthCaptureEscrow.PaymentInfo calldata paymentInfo, uint256 saltNonce)
        external
        nonReentrant
    {
        bytes32 pih = _checkBinding(paymentInfo, paymentInfo.receiver, address(POLICY), saltNonce);
        GoodsReceipt.Receipt memory r = RECEIPTS.receiptOf(pih);
        if (!r.exists) revert NothingToSettle();
        uint256 owed = POLICY.capturable(paymentInfo);
        if (owed > 0) _captureWithFee(paymentInfo, pih, owed);
        MandateRegistry.Closed memory c = REGISTRY.closedOf(pih);
        if (r.complete || r.arbitrated || (block.timestamp > c.deliverBy && !_awaitingArbiter(r, c))) {
            _releaseAndClose(paymentInfo, pih);
        } else if (owed == 0) {
            revert NothingToSettle();
        }
    }

    /// @notice The buyer disputed and nothing was counted in by the delivery date: release the whole hold.
    function releaseUndelivered(AuthCaptureEscrow.PaymentInfo calldata paymentInfo, uint256 saltNonce)
        external
        nonReentrant
    {
        bytes32 pih = _checkBinding(paymentInfo, paymentInfo.receiver, address(POLICY), saltNonce);
        GoodsReceipt.Receipt memory r = RECEIPTS.receiptOf(pih);
        MandateRegistry.Closed memory c = REGISTRY.closedOf(pih);
        if (r.exists || !r.disputed || block.timestamp <= c.deliverBy || _awaitingArbiter(r, c)) revert NotReleasable();
        _releaseAndClose(paymentInfo, pih);
    }

    /// @notice The buyer neither counted in nor disputed before the acceptance window closed:
    ///         the supplier takes the hold.
    function claimAfterWindow(AuthCaptureEscrow.PaymentInfo calldata paymentInfo, uint256 saltNonce)
        external
        nonReentrant
    {
        bytes32 pih = _checkBinding(paymentInfo, paymentInfo.receiver, address(POLICY), saltNonce);
        GoodsReceipt.Receipt memory r = RECEIPTS.receiptOf(pih);
        if (r.exists || r.disputed) revert NotClaimable();
        uint256 owed = POLICY.capturable(paymentInfo);
        if (owed == 0) revert NotClaimable();
        _captureWithFee(paymentInfo, pih, owed);
        _releaseAndClose(paymentInfo, pih);
    }

    // ── internals ────────────────────────────────────────────────────────

    function _captureWithFee(AuthCaptureEscrow.PaymentInfo calldata pi, bytes32 pih, uint256 amount) internal {
        uint256 fee = amount * pi.maxFeeBps / 10_000;
        ESCROW.capture(pi, amount, fee, pi.feeReceiver); // escrow requires the configured receiver even at zero fee
        emit Captured(pih, amount, fee);
    }

    /// @dev a dispute is open, the mandate names an arbiter and the acceptance window (the arbiter's time) is still open
    function _awaitingArbiter(GoodsReceipt.Receipt memory r, MandateRegistry.Closed memory c) internal view returns (bool) {
        if (!r.disputed || r.arbitrated) return false;
        MandateRegistry.MandateState memory ms = REGISTRY.mandateOf(c.mandateId);
        return ms.arbiterId != 0 && block.timestamp <= uint256(c.deliverBy) + ms.acceptanceWindow;
    }

    function _releaseAndClose(AuthCaptureEscrow.PaymentInfo calldata pi, bytes32 pih) internal {
        if (closed[pih]) revert AlreadyClosed();
        (bool funded, uint120 held, uint120 refundable) = ESCROW.paymentState(pih);
        if (!funded) revert NothingToSettle(); // a presented order that was never held has nothing to close
        closed[pih] = true;
        if (held > 0) {
            ESCROW.void(pi);
            POLICY.onRelease(pih, uint96(held));
            emit Released(pih, held);
        }
        MandateRegistry.Closed memory c = REGISTRY.closedOf(pih);
        uint8 fill = uint8(uint256(refundable) * 100 / c.amount);
        FillRecord storage f = fillRecordOf[c.merchantId];
        f.orders += 1;
        f.ordered += c.amount;
        f.delivered += uint96(refundable);
        emit Closed(pih, refundable, c.amount, fill);
        // an unavailable reputation registry must never block settlement
        try REPUTATION.giveFeedback(c.merchantId, int128(uint128(fill)), 0, "fill-rate", "checkweigh", "", "", pih) {}
            catch {}
    }

    function _checkBinding(AuthCaptureEscrow.PaymentInfo calldata pi, address authorizer, address policy, uint256 saltNonce)
        internal
        view
        returns (bytes32)
    {
        if (pi.operator != address(this)) revert WrongOperator();
        if (authorizer == address(0)) revert ZeroAuthorizer();
        if (policy != address(POLICY)) revert InvalidPolicy();
        if (pi.salt != X402Binding.salt(authorizer, policy, saltNonce)) revert SaltMismatch();
        return ESCROW.getHash(pi);
    }

    function _checkSignature(address authorizer, bytes32 structHash, bytes calldata sig) internal view {
        if (!SignatureCheckerLib.isValidSignatureNowCalldata(authorizer, _hashTypedData(structHash), sig)) {
            revert InvalidSignature();
        }
    }

    function _checkExpectedBalances(bytes32 pih, ExpectedBalances calldata expected) internal view {
        (, uint120 capturableAmount, uint120 refundableAmount) = ESCROW.paymentState(pih);
        if (capturableAmount != expected.capturableAmount || refundableAmount != expected.refundableAmount) {
            revert UnexpectedPaymentState();
        }
    }

    /// @notice EIP-712 digest in the operator's domain (receiver-authorizer signatures).
    function hashTypedData(bytes32 structHash) external view returns (bytes32) {
        return _hashTypedData(structHash);
    }
}
