// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Payment-identity helpers from the x402 `auth-capture` EVM binding.
library X402Binding {
    /// @dev Commits the receiver authorizer and the policy contract into PaymentInfo.salt,
    ///      so the client's own token authorization fixes which rules govern its money.
    bytes32 internal constant SALT_BINDING_TYPEHASH =
        keccak256("x402AuthCaptureSaltBinding(address receiverAuthorizer,address policy,uint256 saltNonce)");

    function salt(address receiverAuthorizer, address policy, uint256 saltNonce) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(SALT_BINDING_TYPEHASH, receiverAuthorizer, policy, saltNonce)));
    }
}
