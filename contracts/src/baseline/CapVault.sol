// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

/// @title CapVault
/// @notice The comparison baseline for the Merchant Trap Pack: the common agent-spending design —
///         an owner-funded vault, an agent session key with a per-payment cap, a rolling daily cap,
///         an expiry, a merchant allowlist and a kill switch. Payments are pushed to the merchant
///         up front. It is configured with the same limits as the Checkweigh mandate it is compared to.
contract CapVault {
    address public immutable OWNER;
    address public immutable TOKEN;

    address public agent;
    uint96 public perPaymentCap;
    uint96 public dailyCap;
    uint48 public expiresAt;
    bool public killed;

    uint256 public windowStart;
    uint96 public spentInWindow;
    mapping(address merchant => bool) public allowed;

    event AgentSet(address indexed agent, uint96 perPaymentCap, uint96 dailyCap, uint48 expiresAt);
    event MerchantAllowed(address indexed merchant, bool allowed);
    event Paid(address indexed merchant, uint256 amount, bytes32 indexed ref);
    event Killed();

    error NotOwner();
    error NotAgent();
    error Expired();
    error IsKilled();
    error MerchantNotAllowed();
    error OverPaymentCap();
    error OverDailyCap();

    constructor(address owner, address token) {
        OWNER = owner;
        TOKEN = token;
    }

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    function setAgent(address agent_, uint96 perPaymentCap_, uint96 dailyCap_, uint48 expiresAt_) external onlyOwner {
        agent = agent_;
        perPaymentCap = perPaymentCap_;
        dailyCap = dailyCap_;
        expiresAt = expiresAt_;
        killed = false;
        emit AgentSet(agent_, perPaymentCap_, dailyCap_, expiresAt_);
    }

    function allow(address merchant, bool ok) external onlyOwner {
        allowed[merchant] = ok;
        emit MerchantAllowed(merchant, ok);
    }

    function kill() external onlyOwner {
        killed = true;
        emit Killed();
    }

    function withdraw(uint256 amount) external onlyOwner {
        SafeTransferLib.safeTransfer(TOKEN, OWNER, amount);
    }

    function pay(address merchant, uint96 amount, bytes32 ref) external {
        if (msg.sender != agent) revert NotAgent();
        if (killed) revert IsKilled();
        if (block.timestamp >= expiresAt) revert Expired();
        if (!allowed[merchant]) revert MerchantNotAllowed();
        if (amount > perPaymentCap) revert OverPaymentCap();
        if (block.timestamp >= windowStart + 1 days) {
            windowStart = block.timestamp;
            spentInWindow = 0;
        }
        if (spentInWindow + amount > dailyCap) revert OverDailyCap();
        spentInWindow += amount;
        SafeTransferLib.safeTransfer(TOKEN, merchant, amount);
        emit Paid(merchant, amount, ref);
    }
}
