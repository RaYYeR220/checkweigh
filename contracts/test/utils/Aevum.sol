// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Live QDay Aevum testnet addresses (chain 44005) used by fork tests and scripts.
library Aevum {
    uint256 internal constant CHAIN_ID = 44005;
    /// @dev pinned fork block: deterministic tests + local RPC cache
    uint256 internal constant FORK_BLOCK = 5_130_000;
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address internal constant ENTRYPOINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address internal constant KERNEL_FACTORY = 0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419;
    address internal constant KERNEL_IMPL = 0xBAC849bB641841b44E965fB01A4Bf5F074f84b4D;
    address internal constant ECDSA_VALIDATOR = 0x845ADb2C711129d4f3966735eD98a9F09fC4cE57;
    address internal constant ECDSA_SIGNER = 0x6A6F069E2a08c2468e7724Ab3250CdBFBA14D4FF;
    address internal constant MULTICALL3 = 0xcA11bde05977b3631167028862bE2a173976CA11;
    address internal constant AGENT_IDENTITY = 0xF45E7f39Caba1d2055f613970575a7e7069636Be;
    /// @dev large tUSD8 holder, used only to fund accounts inside fork tests
    address internal constant TUSD8_WHALE = 0x693E322361bdBC101F4028596e89aAcE407Bb09f;
}
