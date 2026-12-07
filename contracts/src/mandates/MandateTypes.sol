// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice AP2 v0.2 mandates, expressed as EIP-712 structs so a contract can check them.
///
///   OpenMandate     ≈ mandate.checkout.open.1 + mandate.payment.open.1 (user → agent, with limits)
///   Checkout        ≈ the merchant-signed checkout payload (checkout_jwt)
///   PaymentMandate  ≈ mandate.payment.1, the closed form the agent signs for one checkout
///
/// Amounts are token base units (tUSD8 has 6 decimals).

/// @dev checkout.line_items requirement plus a unit-price ceiling.
struct LineRule {
    bytes32 sku;
    uint32 maxQty;
    uint96 maxUnitPrice;
}

struct OpenMandate {
    address account; // payment instrument: the owner's smart account
    address agent; // cnf: the agent's session key
    uint256[] payees; // ERC-8004 agentIds allowed as merchants / payees
    LineRule[] lines; // items the agent may buy, with quantity and price ceilings
    uint96 maxPerOrder; // payment.amount_range.max
    uint96 budget; // payment.budget.max, per period
    uint32 period; // payment.agent_recurrence.frequency, in seconds
    uint16 maxOrdersPerPeriod; // payment.agent_recurrence.max_occurrences, per period
    uint48 notBefore; // iat
    uint48 expiresAt; // exp
    uint32 acceptanceWindow; // after deliverBy, how long silence still is not acceptance
    uint256 arbiterId; // optional ERC-8004 agentId that may settle disputes (0 = none)
    bytes32 salt;
}

struct Line {
    bytes32 sku;
    uint32 qty;
    uint96 unitPrice;
}

struct Checkout {
    uint256 merchantId; // ERC-8004 agentId of the merchant
    bytes32 orderRef; // merchant's order reference
    Line[] lines; // sorted by sku, strictly increasing
    uint96 total; // Σ qty · unitPrice
    uint48 deliverBy;
    uint48 expiresAt;
}

struct PaymentMandate {
    bytes32 mandateId; // struct hash of the OpenMandate
    bytes32 checkoutHash; // transaction_id: struct hash of the Checkout
    uint256 payeeId; // = checkout.merchantId
    uint96 amount; // = checkout.total
    uint48 issuedAt;
}

library MandateHash {
    bytes32 internal constant LINE_RULE_TYPEHASH = keccak256("LineRule(bytes32 sku,uint32 maxQty,uint96 maxUnitPrice)");

    bytes32 internal constant OPEN_MANDATE_TYPEHASH = keccak256(
        "OpenMandate(address account,address agent,uint256[] payees,LineRule[] lines,uint96 maxPerOrder,uint96 budget,uint32 period,uint16 maxOrdersPerPeriod,uint48 notBefore,uint48 expiresAt,uint32 acceptanceWindow,uint256 arbiterId,bytes32 salt)LineRule(bytes32 sku,uint32 maxQty,uint96 maxUnitPrice)"
    );

    bytes32 internal constant LINE_TYPEHASH = keccak256("Line(bytes32 sku,uint32 qty,uint96 unitPrice)");

    bytes32 internal constant CHECKOUT_TYPEHASH = keccak256(
        "Checkout(uint256 merchantId,bytes32 orderRef,Line[] lines,uint96 total,uint48 deliverBy,uint48 expiresAt)Line(bytes32 sku,uint32 qty,uint96 unitPrice)"
    );

    bytes32 internal constant PAYMENT_MANDATE_TYPEHASH =
        keccak256("PaymentMandate(bytes32 mandateId,bytes32 checkoutHash,uint256 payeeId,uint96 amount,uint48 issuedAt)");

    function hash(OpenMandate calldata m) internal pure returns (bytes32) {
        bytes32[] memory ruleHashes = new bytes32[](m.lines.length);
        for (uint256 i; i < m.lines.length; ++i) {
            ruleHashes[i] =
                keccak256(abi.encode(LINE_RULE_TYPEHASH, m.lines[i].sku, m.lines[i].maxQty, m.lines[i].maxUnitPrice));
        }
        return keccak256(
            bytes.concat(
                abi.encode(
                    OPEN_MANDATE_TYPEHASH,
                    m.account,
                    m.agent,
                    keccak256(abi.encodePacked(m.payees)),
                    keccak256(abi.encodePacked(ruleHashes)),
                    m.maxPerOrder,
                    m.budget,
                    m.period
                ),
                abi.encode(m.maxOrdersPerPeriod, m.notBefore, m.expiresAt, m.acceptanceWindow, m.arbiterId, m.salt)
            )
        );
    }

    function hash(Checkout calldata c) internal pure returns (bytes32) {
        bytes32[] memory lineHashes = new bytes32[](c.lines.length);
        for (uint256 i; i < c.lines.length; ++i) {
            lineHashes[i] = keccak256(abi.encode(LINE_TYPEHASH, c.lines[i].sku, c.lines[i].qty, c.lines[i].unitPrice));
        }
        return keccak256(
            abi.encode(
                CHECKOUT_TYPEHASH,
                c.merchantId,
                c.orderRef,
                keccak256(abi.encodePacked(lineHashes)),
                c.total,
                c.deliverBy,
                c.expiresAt
            )
        );
    }

    function hash(PaymentMandate calldata p) internal pure returns (bytes32) {
        return keccak256(abi.encode(PAYMENT_MANDATE_TYPEHASH, p.mandateId, p.checkoutHash, p.payeeId, p.amount, p.issuedAt));
    }
}
