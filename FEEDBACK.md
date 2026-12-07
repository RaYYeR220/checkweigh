# Developer feedback

Notes from building Checkweigh on QDay's Aevum testnet: what worked, what broke, and the fixes we used. Each item names the exact version and, where it applies, the test in this repo that reproduces it.

## QDay / Aevum testnet

**What worked well**
- Aevum carries byte-for-byte canonical deployments of ERC-4337 EntryPoint v0.7 and ZeroDev Kernel v3.1 (factory, implementation, ECDSA validator, ECDSA session-key signer). We checked the code hashes against Base Sepolia. Standard account-abstraction SDKs work against chain 44005 without changes.
- tUSD8 is a Circle FiatToken v2.2. It supports EIP-3009 with the `bytes` signature variants, so a smart account can authorize a transfer through ERC-1271. That single fact is what lets an agent's session key fund an escrow hold without holding the owner's key.
- QDay AgentIdentity (`0xF45E…36Be`) implements the ERC-8004 identity interface, including `isAuthorizedOrOwner`. That was enough to run an ERC-8004 reputation registry against it unchanged.
- One-second blocks make multi-step flows (hold → count-in → settle) feel instant.

**Friction**
1. **The EVM level is Shanghai.** There is no `TSTORE`/`TLOAD`/`MCOPY` and no EIP-7702. The starter kit says so, but most 2026 Solidity libraries default to Cancun, so it is the first thing a builder hits. Two of our dependencies needed ports (see below). The `invalid opcode` error doesn't say which opcode failed.
2. **Unlisted infrastructure.** AgentIdentity, the EntryPoint and the Kernel deployments are live, but none is on the Official Links page and AgentIdentity's source isn't verified on the explorer. We found them by probing addresses and reading bytecode. A single table of live contracts, with verified sources, would save every builder an afternoon.
3. **The x402 facilitator supports only `exact` and `qday:erc4337`.** Nothing on Aevum supports the `upto`, `batch-settlement` or `auth-capture` schemes. We implemented `auth-capture` ourselves (see below).
4. **RPC limits.** `eth_getLogs` is capped at 1,000 blocks, about 17 minutes of chain time. The advertised `wss://` endpoint doesn't upgrade. Indexers must page aggressively.
5. **The faucets disagree with the challenge FAQ.** The web faucet asks for a mainnet ETH/USDT/USDC balance; the FAQ says nothing is needed.

## Upstream findings

### ZeroDev Kernel v3.1 – v3.3: permission signatures with per-policy data always fail ERC-1271
`ValidationManager._checkSignaturePolicy` hands `sig` to `_checkPermissionPolicy`, which slices each policy's segment off a **local copy**. Back in `_checkSignaturePolicy`, the check `uint8(bytes1(sig[0])) != 255` runs on the **original** slice, which still starts with the first policy's index byte. So any ERC-1271 signature that carries per-policy data reverts with `SignerPrefixNotPresent`. Policies in that path can only ever see the hash. The same code is present at tags v3.2 and v3.3.

- **Effect:** a policy can't inspect what a session key is signing in the ERC-1271 path; it only sees the 32-byte hash.
- **Our workaround:** the policy accepts a hash only if a registry has already approved that exact digest on-chain (`MandatePolicy` + `MandateRegistry.approvedMandateOf`). The account signature is then `0x02 ‖ permissionId ‖ 0xff ‖ ecdsa(wrappedHash)`.
- **Repro:** `contracts/test/KernelPolicyDataFinding.t.sol` (fork of Aevum, canonical Kernel v3.1): the hash-only signature validates; the same signature with a policy segment `0x00 ‖ uint64(len) ‖ data` reverts `SignerPrefixNotPresent`.

### base/commerce-payments v1.1.0 cannot run before Cancun
`AuthCaptureEscrow` inherits solady's `ReentrancyGuardTransient` and overrides `_useTransientReentrancyGuardOnlyOnMainnet()` to return `false`, which forces transient storage on every chain. `SpendPermissionManager` (spend-permissions) declares a `transient` variable. Both fail to compile for Shanghai. Our port swaps in solady's storage guard; the full diff is in [`contracts/PORTING.md`](contracts/PORTING.md).

The consequence for x402: the `auth-capture` EVM binding requires the canonical CREATE2 escrow addresses, so no conformant facilitator can serve a pre-Cancun chain. **Suggestion:** let a network binding name chain-specific escrow and collector addresses (for example a third deployment set, or an `extra.authCaptureEscrow` allowlist per network in `/supported`).

### x402 `auth-capture`: notes from implementing the reserved `policy` operator type
`CheckweighOperator` + `CheckweighPolicy` implement the spec appendix "Future operator type: `policy`" (signature wrapper, read-only `ICaptureAuthorizer` hooks, `ICaptureLifecycle.onAuthorize`). Notes for the spec authors:

- `onAuthorize(PaymentInfo)` gets no `saltNonce`, so a policy that keys state by the client's commitment can't reopen it there. We pass `abi.encode(saltNonce)` as the hooks' `data` argument and index by `paymentInfoHash` for `onAuthorize`. **Suggestion:** give `onAuthorize` the same trailing `data`.
- `void` releases the whole remaining hold. Settling a partial delivery is therefore always "capture the delivered value, then void the rest". The `voidAuthorizerSignature` close-out in the spec covers this; worth stating in the policy appendix too.
- A capture whose fee rounds to zero must still pass the escrow's configured `feeReceiver`. The escrow rejects `feeReceiver = 0` whenever `paymentInfo.feeReceiver` is set, even at zero fee. Easy to miss when computing fees per capture.
- The policy type needs a way to release funds the server never asks to release (the supplier simply doesn't deliver). We added permissionless out-of-band entry points (`settleOnReceipt`, `releaseUndelivered`, `claimAfterWindow`) whose rules the payer already committed to through the salt binding.

### skalenetwork/mldsa-solidity (`088fee2`): one `mcopy` blocks Shanghai
`MLDSA._padLast` uses `mcopy`. Replacing it with a masked word copy makes the verifier run on Shanghai at about 9.28M gas per ML-DSA-65 verification. Signatures from `@noble/post-quantum` 0.7.1 (pure ML-DSA, with a context string) verify on-chain; see `contracts/test/HybridValidator.t.sol`.
