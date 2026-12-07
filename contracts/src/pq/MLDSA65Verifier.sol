// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MLDSA} from "../vendor/mldsa/MLDSA.sol";
import {ML_DSA_65} from "../vendor/mldsa/IMLDSAVerifier.sol";
import {IMLDSA65Verifier} from "./IMLDSA65Verifier.sol";

/// @notice Stand-alone ML-DSA-65 verifier. Holds no state; every caller passes the full public key.
/// @dev Built with via-IR (see foundry.toml compilation restrictions). ~9.2M gas per call on Aevum.
contract MLDSA65Verifier is IMLDSA65Verifier {
    function verify(bytes calldata publicKey, bytes32 digest, bytes calldata signature, bytes calldata context)
        external
        view
        returns (bool)
    {
        return MLDSA.verifyWithContext(ML_DSA_65, publicKey, context, abi.encodePacked(digest), signature);
    }
}
