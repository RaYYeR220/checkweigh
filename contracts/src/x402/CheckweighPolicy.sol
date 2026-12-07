// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICaptureAuthorizer, ICaptureLifecycle} from "./ICaptureAuthorizer.sol";
import {AuthCaptureEscrow} from "../vendor/commerce-payments/AuthCaptureEscrow.sol";
import {MandateRegistry} from "../mandates/MandateRegistry.sol";
import {GoodsReceipt} from "../receipts/GoodsReceipt.sol";

/// @title CheckweighPolicy
/// @notice The rules behind every Checkweigh hold:
///         - a hold needs a presented closed mandate, an active open mandate, and room in the period's
///           budget and order count;
///         - a capture can never exceed what the buyer counted in; with no receipt, the supplier may only
///           take the full hold after the acceptance window, and only if no dispute is open;
///         - instant charges (no hold) are refused.
contract CheckweighPolicy is ICaptureAuthorizer, ICaptureLifecycle {
    struct Usage {
        uint96 spent;
        uint16 orders;
    }

    MandateRegistry public immutable REGISTRY;
    GoodsReceipt public immutable RECEIPTS;
    AuthCaptureEscrow public immutable ESCROW;
    address private immutable WIRER;
    address public operator;

    mapping(bytes32 mandateId => mapping(uint256 periodIndex => Usage)) public usage;
    /// @dev period index + 1 at which a hold was placed (0 = unknown)
    mapping(bytes32 paymentInfoHash => uint256) public holdPeriod;

    event Wired(address operator);
    event BudgetConsumed(bytes32 indexed mandateId, uint256 indexed periodIndex, bytes32 indexed paymentInfoHash, uint96 amount);
    event BudgetRestored(bytes32 indexed mandateId, uint256 indexed periodIndex, bytes32 indexed paymentInfoHash, uint96 amount);

    error AlreadyWired();
    error OnlyOperator();
    error UnknownHold();

    constructor(MandateRegistry registry, GoodsReceipt receipts, AuthCaptureEscrow escrow) {
        REGISTRY = registry;
        RECEIPTS = receipts;
        ESCROW = escrow;
        WIRER = msg.sender;
    }

    function wire(address operator_) external {
        if (msg.sender != WIRER || operator != address(0)) revert AlreadyWired();
        operator = operator_;
        emit Wired(operator_);
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert OnlyOperator();
        _;
    }

    // ── budget ───────────────────────────────────────────────────────────

    function periodIndex(bytes32 mandateId, uint256 timestamp) public view returns (uint256) {
        MandateRegistry.MandateState memory ms = REGISTRY.mandateOf(mandateId);
        if (timestamp <= ms.notBefore || ms.period == 0) return 0;
        return (timestamp - ms.notBefore) / ms.period;
    }

    /// @notice Budget and orders left in the current period.
    function remaining(bytes32 mandateId) public view returns (uint96 budgetLeft, uint16 ordersLeft) {
        MandateRegistry.MandateState memory ms = REGISTRY.mandateOf(mandateId);
        Usage memory u = usage[mandateId][periodIndex(mandateId, block.timestamp)];
        budgetLeft = u.spent >= ms.budget ? 0 : ms.budget - u.spent;
        ordersLeft = u.orders >= ms.maxOrdersPerPeriod ? 0 : ms.maxOrdersPerPeriod - u.orders;
    }

    // ── hooks ────────────────────────────────────────────────────────────

    function authorizeAuthorization(AuthCaptureEscrow.PaymentInfo calldata pi, uint256 amount, bytes calldata data)
        external
        view
        returns (bool)
    {
        MandateRegistry.Closed memory c = REGISTRY.closedOf(ESCROW.getHash(pi));
        if (!c.exists || data.length != 32 || c.paymentMandateHash != bytes32(abi.decode(data, (uint256)))) return false;
        if (!REGISTRY.isActive(c.mandateId) || amount != pi.maxAmount) return false;
        (uint96 budgetLeft, uint16 ordersLeft) = remaining(c.mandateId);
        return amount <= budgetLeft && ordersLeft > 0;
    }

    function onAuthorize(AuthCaptureEscrow.PaymentInfo calldata pi) external onlyOperator {
        bytes32 pih = ESCROW.getHash(pi);
        MandateRegistry.Closed memory c = REGISTRY.closedOf(pih);
        uint256 idx = periodIndex(c.mandateId, block.timestamp);
        Usage storage u = usage[c.mandateId][idx];
        u.spent += uint96(pi.maxAmount);
        u.orders += 1;
        holdPeriod[pih] = idx + 1;
        emit BudgetConsumed(c.mandateId, idx, pih, uint96(pi.maxAmount));
    }

    function authorizeCharge(AuthCaptureEscrow.PaymentInfo calldata, uint256, uint256, address, bytes calldata)
        external
        pure
        returns (bool)
    {
        return false; // money only moves after it was held and counted in
    }

    function authorizeCapture(
        AuthCaptureEscrow.PaymentInfo calldata pi,
        uint256 amount,
        uint256,
        address,
        bytes calldata
    ) external view returns (bool) {
        return amount <= capturable(pi);
    }

    function authorizeVoid(AuthCaptureEscrow.PaymentInfo calldata, bytes calldata) external pure returns (bool) {
        return true; // releasing a hold back to the buyer is always allowed
    }

    /// @notice How much of the hold the supplier may capture right now.
    function capturable(AuthCaptureEscrow.PaymentInfo calldata pi) public view returns (uint256) {
        bytes32 pih = ESCROW.getHash(pi);
        MandateRegistry.Closed memory c = REGISTRY.closedOf(pih);
        if (!c.exists) return 0;
        (, uint120 held,) = ESCROW.paymentState(pih);
        uint256 alreadyCaptured = c.amount - held;
        GoodsReceipt.Receipt memory r = RECEIPTS.receiptOf(pih);
        uint256 ceiling;
        if (r.exists) {
            ceiling = r.value;
        } else if (!r.disputed && block.timestamp > uint256(c.deliverBy) + REGISTRY.mandateOf(c.mandateId).acceptanceWindow) {
            ceiling = c.amount; // silence past the acceptance window counts as delivery
        }
        if (ceiling <= alreadyCaptured) return 0;
        uint256 owed = ceiling - alreadyCaptured;
        return owed < held ? owed : held;
    }

    /// @notice Return released hold value to the budget of the period the hold was placed in.
    function onRelease(bytes32 paymentInfoHash, uint96 released) external onlyOperator {
        uint256 p = holdPeriod[paymentInfoHash];
        if (p == 0) revert UnknownHold();
        bytes32 mandateId = REGISTRY.closedOf(paymentInfoHash).mandateId;
        Usage storage u = usage[mandateId][p - 1];
        u.spent = released >= u.spent ? 0 : u.spent - released;
        emit BudgetRestored(mandateId, p - 1, paymentInfoHash, released);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(ICaptureAuthorizer).interfaceId || interfaceId == type(ICaptureLifecycle).interfaceId
            || interfaceId == 0x01ffc9a7;
    }
}
