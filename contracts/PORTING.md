# Porting notes

Aevum runs a Shanghai-level EVM (`PUSH0` yes; no `TSTORE`/`TLOAD`/`MCOPY`, no EIP-7702). Two vendored dependencies needed small changes to run there. Each change is listed in full.

## base/commerce-payments v1.1.0 (`942ffdd`, MIT)

Vendored files: `AuthCaptureEscrow.sol`, `TokenStore.sol`, `collectors/{TokenCollector,ERC3009PaymentCollector,ERC6492SignatureHandler,OperatorRefundCollector}.sol`, `interfaces/{IERC3009,IMulticall3}.sol`. The Permit2, pre-approval and spend-permission collectors are not vendored (Permit2 is not deployed on Aevum, and `SpendPermissionManager` declares a `transient` variable).

`AuthCaptureEscrow` inherits solady's `ReentrancyGuardTransient` and overrides `_useTransientReentrancyGuardOnlyOnMainnet()` to force transient storage on every chain, so the upstream bytecode hits `TSTORE` on its first guarded call and cannot be compiled for Shanghai at all. The port swaps in solady's storage-based guard:

```diff
-import {ReentrancyGuardTransient} from "solady/utils/ReentrancyGuardTransient.sol";
+import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
-contract AuthCaptureEscrow is ReentrancyGuardTransient {
+contract AuthCaptureEscrow is ReentrancyGuard {
@@
-    /// @dev Override to use transient reentrancy guard on all chains
-    function _useTransientReentrancyGuardOnlyOnMainnet() internal view virtual override returns (bool) {
-        return false;
-    }
```

Behaviour is unchanged; only the gas cost of the guard differs. Because the bytecode differs, the escrow and collectors live at Aevum-specific addresses rather than the canonical CREATE2 set the x402 `auth-capture` EVM binding lists.

## skalenetwork/mldsa-solidity (`088fee2`, MIT)

Vendored files: `MLDSA.sol`, `IMLDSAVerifier.sol` (pure FIPS 204 ML-DSA, tested upstream against NIST ACVP sigVer vectors). Compiled with via-IR through a compilation restriction in `foundry.toml`. The key factory (precomputed keys) is not vendored: it relies on `TSTORE`.

One `mcopy` in `_padLast` (SHAKE padding of the last absorbed block) becomes a word-by-word copy with a masked tail:

```diff
-            mcopy(last, src, len)
+            { let _md := last let _ms := src let _mn := len let _mf := and(_mn, not(31)) for { let _mi := 0 } lt(_mi, _mf) { _mi := add(_mi, 32) } { mstore(add(_md, _mi), mload(add(_ms, _mi))) } let _mr := sub(_mn, _mf) if _mr { let _mk := not(sub(shl(sub(256, shl(3, _mr)), 1), 1)) mstore(add(_md, _mf), or(and(mload(add(_ms, _mf)), _mk), and(mload(add(_md, _mf)), not(_mk)))) } }
```

`test/HybridValidator.t.sol` checks the ported verifier against signatures produced by `@noble/post-quantum` 0.7.1 (`ml_dsa65`, pure ML-DSA with a context string), including tampered-message and wrong-context rejections. Measured on Aevum state: 9.28M gas per verification.
