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
