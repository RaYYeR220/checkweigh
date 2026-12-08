// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "solady/utils/EIP712.sol";
import {SignatureCheckerLib} from "solady/utils/SignatureCheckerLib.sol";
import {MandateRegistry} from "../mandates/MandateRegistry.sol";
import {Line} from "../mandates/MandateTypes.sol";
import {IAgentIdentity} from "../identity/IAgentIdentity.sol";

/// @title GoodsReceipt
/// @notice Goods-received notes for held orders: what was actually counted in, line by line.
///         The value of the latest receipt is the most a supplier can capture from the hold.
/// @dev Signed by the buyer's agent (the mandate's session key) or posted by the paying account, until the
///      acceptance window closes. Revoking the mandate also revokes the agent's count-in rights, and a count-in
///      posted by the account itself cannot be overridden by the agent. While a dispute is open, the mandate's
///      arbiter (an ERC-8004 identity) may post a final receipt.
contract GoodsReceipt is EIP712 {
    bytes32 public constant RECEIPT_TYPEHASH =
        keccak256("GoodsReceipt(bytes32 paymentInfoHash,uint32[] receivedQty,uint16 seq)");
    bytes32 public constant DISPUTE_TYPEHASH = keccak256("Dispute(bytes32 paymentInfoHash,bytes32 reason)");

    struct Receipt {
        uint96 value;
        uint16 seq;
        bool exists;
        bool disputed;
        bool arbitrated;
        bool complete;
    }

    MandateRegistry public immutable REGISTRY;
    IAgentIdentity public immutable IDENTITY;

    mapping(bytes32 paymentInfoHash => Receipt) internal _receipts;
    mapping(bytes32 paymentInfoHash => uint32[]) internal _received;
    /// @notice the paying account counted this order in itself; the agent's receipts no longer apply
    mapping(bytes32 paymentInfoHash => bool) public countedByAccount;

    event ReceiptRecorded(
        bytes32 indexed paymentInfoHash, uint16 seq, uint96 value, bool complete, address indexed by, bool arbitrated
    );
    event DisputeOpened(bytes32 indexed paymentInfoHash, bytes32 reason, address indexed by);

    error UnknownPayment();
    error BadSigner();
    error StaleReceipt();
    error LineCountMismatch();
    error ExceedsOrdered(uint256 line);
    error QuantityDecreased(uint256 line);
    error ReceiptFinal();
    error DisputeWindowClosed();
    error ReceiptWindowClosed();
    error AgentRevoked();

    constructor(MandateRegistry registry, IAgentIdentity identity) {
        REGISTRY = registry;
        IDENTITY = identity;
    }

    function _domainNameAndVersion() internal pure override returns (string memory, string memory) {
        return ("Checkweigh Receipts", "1");
    }

    // ── receipts ─────────────────────────────────────────────────────────

    /// @notice Record what was counted in. Signed by the mandate's agent, or by the arbiter during a dispute.
    function record(bytes32 paymentInfoHash, uint32[] calldata receivedQty, uint16 seq, bytes calldata sig) external {
        (MandateRegistry.Closed memory c, MandateRegistry.MandateState memory ms) = _context(paymentInfoHash);
        bytes32 digest = _hashTypedData(
            keccak256(abi.encode(RECEIPT_TYPEHASH, paymentInfoHash, keccak256(abi.encodePacked(receivedQty)), seq))
        );
        if (SignatureCheckerLib.isValidSignatureNowCalldata(ms.agent, digest, sig)) {
            if (ms.revoked) revert AgentRevoked();
            if (countedByAccount[paymentInfoHash]) revert ReceiptFinal();
            _checkWindow(c, ms);
            _apply(paymentInfoHash, c, receivedQty, seq, false);
            return;
        }
        Receipt storage r = _receipts[paymentInfoHash];
        if (ms.arbiterId != 0 && r.disputed) {
            address arbiter = IDENTITY.getAgentWallet(ms.arbiterId);
            if (arbiter != address(0) && SignatureCheckerLib.isValidSignatureNowCalldata(arbiter, digest, sig)) {
                _apply(paymentInfoHash, c, receivedQty, seq, true);
                return;
            }
        }
        revert BadSigner();
    }

    /// @notice Record a receipt directly from the paying account (owner count-in).
    function recordByAccount(bytes32 paymentInfoHash, uint32[] calldata receivedQty) external {
        (MandateRegistry.Closed memory c, MandateRegistry.MandateState memory ms) = _context(paymentInfoHash);
        if (msg.sender != ms.account) revert BadSigner();
        _checkWindow(c, ms);
        _apply(paymentInfoHash, c, receivedQty, _receipts[paymentInfoHash].seq + 1, false);
        countedByAccount[paymentInfoHash] = true;
    }

    /// @dev after the acceptance window, silence counts as delivery: a late count-in must not undo that
    function _checkWindow(MandateRegistry.Closed memory c, MandateRegistry.MandateState memory ms) internal view {
        if (block.timestamp > uint256(c.deliverBy) + ms.acceptanceWindow) revert ReceiptWindowClosed();
    }

    function _apply(
        bytes32 paymentInfoHash,
        MandateRegistry.Closed memory,
        uint32[] calldata receivedQty,
        uint16 seq,
        bool byArbiter
    ) internal {
        Receipt storage r = _receipts[paymentInfoHash];
        if (r.arbitrated) revert ReceiptFinal();
        if (seq <= r.seq) revert StaleReceipt();
        Line[] memory lines = REGISTRY.linesOf(paymentInfoHash);
        if (receivedQty.length != lines.length) revert LineCountMismatch();
        uint32[] storage prev = _received[paymentInfoHash];
        bool hadPrev = prev.length == lines.length;
        uint256 value;
        bool complete = true;
        for (uint256 i; i < lines.length; ++i) {
            uint32 q = receivedQty[i];
            if (q > lines[i].qty) revert ExceedsOrdered(i);
            if (!byArbiter && hadPrev && q < prev[i]) revert QuantityDecreased(i);
            if (q < lines[i].qty) complete = false;
            value += uint256(q) * lines[i].unitPrice;
        }
        if (hadPrev) {
            for (uint256 i; i < lines.length; ++i) {
                prev[i] = receivedQty[i];
            }
        } else {
            _received[paymentInfoHash] = receivedQty;
        }
        r.value = uint96(value);
        r.seq = seq;
        r.exists = true;
        r.complete = complete;
        if (byArbiter) r.arbitrated = true;
        emit ReceiptRecorded(paymentInfoHash, seq, uint96(value), complete, msg.sender, byArbiter);
    }

    // ── disputes ─────────────────────────────────────────────────────────

    /// @notice Open a dispute (e.g. nothing arrived). Stops the supplier claiming the full hold after the
    ///         acceptance window and lets the arbiter, if the mandate names one, post the final receipt.
    function dispute(bytes32 paymentInfoHash, bytes32 reason, bytes calldata sig) external {
        (MandateRegistry.Closed memory c, MandateRegistry.MandateState memory ms) = _context(paymentInfoHash);
        bytes32 digest = _hashTypedData(keccak256(abi.encode(DISPUTE_TYPEHASH, paymentInfoHash, reason)));
        if (!SignatureCheckerLib.isValidSignatureNowCalldata(ms.agent, digest, sig)) revert BadSigner();
        _open(paymentInfoHash, c, ms, reason);
    }

    function disputeByAccount(bytes32 paymentInfoHash, bytes32 reason) external {
        (MandateRegistry.Closed memory c, MandateRegistry.MandateState memory ms) = _context(paymentInfoHash);
        if (msg.sender != ms.account) revert BadSigner();
        _open(paymentInfoHash, c, ms, reason);
    }

    function _open(
        bytes32 paymentInfoHash,
        MandateRegistry.Closed memory c,
        MandateRegistry.MandateState memory ms,
        bytes32 reason
    ) internal {
        if (block.timestamp > uint256(c.deliverBy) + ms.acceptanceWindow) revert DisputeWindowClosed();
        Receipt storage r = _receipts[paymentInfoHash];
        if (r.arbitrated) revert ReceiptFinal();
        r.disputed = true;
        emit DisputeOpened(paymentInfoHash, reason, msg.sender);
    }

    // ── views ────────────────────────────────────────────────────────────

    function receiptOf(bytes32 paymentInfoHash) external view returns (Receipt memory) {
        return _receipts[paymentInfoHash];
    }

    function receivedOf(bytes32 paymentInfoHash) external view returns (uint32[] memory) {
        return _received[paymentInfoHash];
    }

    function hashTypedData(bytes32 structHash) external view returns (bytes32) {
        return _hashTypedData(structHash);
    }

    function _context(bytes32 paymentInfoHash)
        internal
        view
        returns (MandateRegistry.Closed memory c, MandateRegistry.MandateState memory ms)
    {
        c = REGISTRY.closedOf(paymentInfoHash);
        if (!c.exists) revert UnknownPayment();
        ms = REGISTRY.mandateOf(c.mandateId);
    }
}
