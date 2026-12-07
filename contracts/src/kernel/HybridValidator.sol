// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "solady/utils/ECDSA.sol";
import {
    IValidator,
    PackedUserOperation,
    MODULE_TYPE_VALIDATOR,
    SIG_VALIDATION_SUCCESS,
    SIG_VALIDATION_FAILED,
    ERC1271_MAGICVALUE,
    ERC1271_INVALID
} from "./IKernelModules.sol";
import {IMLDSA65Verifier} from "../pq/IMLDSA65Verifier.sol";

/// @title HybridValidator
/// @notice Kernel root validator that needs two signatures over every owner operation:
///         a classic ECDSA signature AND a post-quantum ML-DSA-65 (FIPS 204) signature, both
///         checked on-chain. Breaking one scheme is not enough to act as the owner.
/// @dev Signature layout: ecdsa(65 bytes) ‖ mldsa65(3309 bytes), both over the same 32-byte hash
///      (the userOpHash, or Kernel's wrapped hash for ERC-1271). ECDSA may be raw or EIP-191 prefixed.
///      The ML-DSA public key lives in storage keyed by the account (ERC-7562 associated storage),
///      so validation stays inside the rules public bundlers enforce.
contract HybridValidator is IValidator {
    uint256 public constant PK_BYTES = 1952;
    uint256 public constant SIG_BYTES = 3309;
    uint256 internal constant PK_WORDS = 61;
    bytes public constant CONTEXT = "CHECKWEIGH-ROOT-v1";

    IMLDSA65Verifier public immutable VERIFIER;

    mapping(address account => address) public ownerOf;
    mapping(address account => bytes32) public pkHashOf;
    mapping(address account => bytes32[PK_WORDS]) internal _pk;

    event HybridOwnerSet(address indexed account, address indexed owner, bytes32 pkHash);
    event HybridOwnerCleared(address indexed account);

    error AlreadyInitialized();
    error InvalidInstallData();

    constructor(IMLDSA65Verifier verifier) {
        VERIFIER = verifier;
    }

    /// @param data abi.encodePacked(address owner, bytes publicKey) — 20 + 1952 bytes.
    function onInstall(bytes calldata data) external payable {
        if (ownerOf[msg.sender] != address(0)) revert AlreadyInitialized();
        if (data.length != 20 + PK_BYTES) revert InvalidInstallData();
        address owner = address(bytes20(data[0:20]));
        if (owner == address(0)) revert InvalidInstallData();
        bytes calldata pk = data[20:];
        bytes32[PK_WORDS] storage words = _pk[msg.sender];
        for (uint256 i; i < PK_WORDS; ++i) {
            words[i] = bytes32(pk[i * 32:(i + 1) * 32]);
        }
        bytes32 pkHash = keccak256(pk);
        ownerOf[msg.sender] = owner;
        pkHashOf[msg.sender] = pkHash;
        emit HybridOwnerSet(msg.sender, owner, pkHash);
    }

    function onUninstall(bytes calldata) external payable {
        delete ownerOf[msg.sender];
        delete pkHashOf[msg.sender];
        delete _pk[msg.sender];
        emit HybridOwnerCleared(msg.sender);
    }

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_VALIDATOR;
    }

    function isInitialized(address smartAccount) external view returns (bool) {
        return ownerOf[smartAccount] != address(0);
    }

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash)
        external
        payable
        returns (uint256)
    {
        return _verify(msg.sender, userOpHash, userOp.signature) ? SIG_VALIDATION_SUCCESS : SIG_VALIDATION_FAILED;
    }

    function isValidSignatureWithSender(address, bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        return _verify(msg.sender, hash, sig) ? ERC1271_MAGICVALUE : ERC1271_INVALID;
    }

    /// @notice The account's ML-DSA-65 public key (1952 bytes).
    function publicKeyOf(address account) public view returns (bytes memory pk) {
        bytes32[PK_WORDS] storage words = _pk[account];
        pk = new bytes(PK_BYTES);
        for (uint256 i; i < PK_WORDS; ++i) {
            bytes32 w = words[i];
            assembly {
                mstore(add(add(pk, 32), mul(i, 32)), w)
            }
        }
    }

    /// @notice Check a hybrid signature for `account` without going through the account.
    function isValidHybridSignature(address account, bytes32 hash, bytes calldata sig) external view returns (bool) {
        return _verify(account, hash, sig);
    }

    function _verify(address account, bytes32 hash, bytes calldata sig) internal view returns (bool) {
        if (sig.length != 65 + SIG_BYTES) return false;
        address owner = ownerOf[account];
        if (owner == address(0)) return false;
        bytes calldata ecdsaSig = sig[0:65];
        if (
            ECDSA.tryRecoverCalldata(hash, ecdsaSig) != owner
                && ECDSA.tryRecoverCalldata(ECDSA.toEthSignedMessageHash(hash), ecdsaSig) != owner
        ) return false;
        return VERIFIER.verify(publicKeyOf(account), hash, sig[65:], CONTEXT);
    }
}
