// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Pure ML-DSA-65 (FIPS 204, Algorithm 3) over a 32-byte message with a context string.
interface IMLDSA65Verifier {
    /// @param publicKey 1952-byte encoded public key.
    /// @param digest    the 32-byte message (callers sign hashes, never HashML-DSA prehashes).
    /// @param signature 3309-byte signature.
    /// @param context   FIPS 204 context string (≤ 255 bytes).
    function verify(bytes calldata publicKey, bytes32 digest, bytes calldata signature, bytes calldata context)
        external
        view
        returns (bool);
}
