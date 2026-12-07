// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AuthCaptureEscrow} from "../vendor/commerce-payments/AuthCaptureEscrow.sol";

/// @notice Read-only policy hooks consulted by an x402 `auth-capture` operator of type "policy"
///         (x402 spec, schemes/auth-capture/scheme_auth_capture_evm.md, appendix "Future operator type: policy").
///         Each hook answers yes or no; the operator's own binding, signature and balance checks run regardless.
interface ICaptureAuthorizer {
    function authorizeAuthorization(AuthCaptureEscrow.PaymentInfo calldata paymentInfo, uint256 amount, bytes calldata data)
        external
        view
        returns (bool);

    function authorizeCharge(
        AuthCaptureEscrow.PaymentInfo calldata paymentInfo,
        uint256 amount,
        uint256 feeAmount,
        address feeReceiver,
        bytes calldata data
    ) external view returns (bool);

    function authorizeCapture(
        AuthCaptureEscrow.PaymentInfo calldata paymentInfo,
        uint256 amount,
        uint256 feeAmount,
        address feeReceiver,
        bytes calldata data
    ) external view returns (bool);

    function authorizeVoid(AuthCaptureEscrow.PaymentInfo calldata paymentInfo, bytes calldata data)
        external
        view
        returns (bool);
}

/// @notice The one mutating hook the spec defines: called after a successful `authorize`.
interface ICaptureLifecycle {
    function onAuthorize(AuthCaptureEscrow.PaymentInfo calldata paymentInfo) external;
}
