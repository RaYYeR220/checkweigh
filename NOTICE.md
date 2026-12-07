# Third-party code

| Component | Source | License | Where |
|---|---|---|---|
| AuthCaptureEscrow, TokenStore, token collectors | [base/commerce-payments](https://github.com/base/commerce-payments) @ `942ffdd` (v1.1.0) | MIT | `contracts/src/vendor/commerce-payments/` (Shanghai port, see `contracts/PORTING.md`) |
| ML-DSA (FIPS 204) verifier | [skalenetwork/mldsa-solidity](https://github.com/skalenetwork/mldsa-solidity) @ `088fee2` | MIT | `contracts/src/vendor/mldsa/` (Shanghai port, see `contracts/PORTING.md`) |
| @noble/post-quantum | [paulmillr/noble-post-quantum](https://github.com/paulmillr/noble-post-quantum) 0.7.1 | MIT | ML-DSA-65 signing (tests, SDK) |
| forge-std | [foundry-rs/forge-std](https://github.com/foundry-rs/forge-std) | MIT / Apache-2.0 | `contracts/lib/forge-std` |
| solady | [vectorized/solady](https://github.com/vectorized/solady) v0.1.26 | MIT | `contracts/lib/solady` |
| OpenZeppelin Contracts | [OpenZeppelin/openzeppelin-contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) v5.1.0 | MIT | `contracts/lib/openzeppelin-contracts` |
