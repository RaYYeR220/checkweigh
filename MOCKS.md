# What is real and what is simulated

| Part | Real | Simulated |
|---|---|---|
| Chain, token, accounts | Aevum testnet, tUSD8, Kernel v3.1 accounts, EntryPoint v0.7 | — |
| Contracts and every hold, capture, release, refusal | on-chain, source-verified | — |
| Owner signatures (ECDSA + ML-DSA-65) | real keys, verified on-chain | the owner key is held by the demo server, not a person |
| Supplier identities | registered on QDay AgentIdentity (ERC-8004) | the businesses behind them (Harbour Roast, Kowloon Dairy Co, Pak Shing Paper, Harbor Roast) are fictional |
| Supplier carts, signatures, capture attempts | real EIP-712 signatures by the supplier keys | the supplier keys are held by the demo server; their misbehaviour is a demo control |
| Deliveries | the count-in receipt is a real signed, on-chain record | what "arrived" is decided by the chosen behaviour, on a demo clock (`DEMO_DELIVERY_SECONDS`) |
| Prices | — | demo-scale tUSD8 (real prices ÷ 1,000) so a day of faucet funds covers a night |
| Purchasing plan | a real language-model call when a key is configured | otherwise a scripted standing order (labelled) |
| Baseline wallet in the Trap Pack | a real contract on Aevum with the same limits | it represents the common design; it is not any specific project |
| Takings after a demo run | — | the demo sends supplier takings back to the café so the next visitor can run again |
