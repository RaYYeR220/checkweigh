# Proof

Everything here is on QDay Aevum testnet (chain 44005) and opens in the explorer. `pnpm verify:onchain` re-checks all of it from a clean checkout in under a minute: contracts and verified sources, the hybrid account, the mandate, every Trap Pack transaction, plus two negative controls that must fail.

## Contracts (all source-verified on Blockscout)

<!-- contracts -->
| Contract | Address (verified source) |
|---|---|
| MandateRegistry — AP2 mandates, closed-mandate checks | [`0x3BA09d1C9Ea484Bb3990805B40007d362aADa5a3`](https://explorer-test.qday.info/address/0x3BA09d1C9Ea484Bb3990805B40007d362aADa5a3) |
| CheckweighOperator — x402 auth-capture operator, type "policy" | [`0x9A4293cA7e3BD3f6DA0711BcD3F77eCA27A14aa4`](https://explorer-test.qday.info/address/0x9A4293cA7e3BD3f6DA0711BcD3F77eCA27A14aa4) |
| CheckweighPolicy — budget, recurrence and capture rules | [`0x2C4D1a3Ce4aDC288d1AC5605eb39c5eB0Dcd7302`](https://explorer-test.qday.info/address/0x2C4D1a3Ce4aDC288d1AC5605eb39c5eB0Dcd7302) |
| GoodsReceipt — count-in receipts and disputes | [`0x6194A53a0Fe8B485707F740F99FEDEaFeD2aE1CE`](https://explorer-test.qday.info/address/0x6194A53a0Fe8B485707F740F99FEDEaFeD2aE1CE) |
| MandatePolicy — Kernel session-key policy | [`0xe9a259Df4d34D39A8626d3e014F4e8C271B8D2D8`](https://explorer-test.qday.info/address/0xe9a259Df4d34D39A8626d3e014F4e8C271B8D2D8) |
| HybridValidator — Kernel root, ECDSA + ML-DSA-65 | [`0xEd72AE6E437B41F55c96BB6558596C318c793490`](https://explorer-test.qday.info/address/0xEd72AE6E437B41F55c96BB6558596C318c793490) |
| MLDSA65Verifier — FIPS 204 verifier | [`0xD26D514d7fDF276697C52Ef1F0aACD933faA7276`](https://explorer-test.qday.info/address/0xD26D514d7fDF276697C52Ef1F0aACD933faA7276) |
| AuthCaptureEscrow — commerce-payments v1.1 (Shanghai build) | [`0xf3767FF57d310715Ce075d027A771962c14C4F37`](https://explorer-test.qday.info/address/0xf3767FF57d310715Ce075d027A771962c14C4F37) |
| ERC3009PaymentCollector | [`0x2971b3b64798504765a87C570193E5BE7Ebc5793`](https://explorer-test.qday.info/address/0x2971b3b64798504765a87C570193E5BE7Ebc5793) |
| ReputationRegistry — ERC-8004 reputation | [`0x35B0f511050d64A1AEE051A89F661A85a09E5cDB`](https://explorer-test.qday.info/address/0x35B0f511050d64A1AEE051A89F661A85a09E5cDB) |
| QDay AgentIdentity (ERC-8004 identity, existing) | [`0xF45E7f39Caba1d2055f613970575a7e7069636Be`](https://explorer-test.qday.info/address/0xF45E7f39Caba1d2055f613970575a7e7069636Be) |
| Kernel v3.1 factory / EntryPoint v0.7 (existing) | [`0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419`](https://explorer-test.qday.info/address/0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419) / [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) |
| tUSD8 (existing) | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
<!-- /contracts -->

## The café

<!-- cafe -->
- Café account (Kernel v3.1, hybrid post-quantum owner): [`0x60005d047f1B3c75717424bd20C37c5853a449CE`](https://explorer-test.qday.info/address/0x60005d047f1B3c75717424bd20C37c5853a449CE)
- Created, mandate registered and agent key installed in one owner user operation: [0x137421d5…](https://explorer-test.qday.info/tx/0x137421d5ca64923463057e7ec15357b9f84a4800157ce18c14101bc39e469ec9)
- Current demo mandate `0xa769f42df550184e2379c1e2601b15f0a6b5459443de41472706d3508249b918` (permission `0xa769f42d`), registered in that operation
- Suppliers on QDay AgentIdentity: Harbour Roast #1858, Kowloon Dairy Co #1859, Pak Shing Paper #1860, Harbor Roast #1861; arbiter Kowloon Trade Mediation #1862
<!-- /cafe -->

## v1, retired

The first deployment (startBlock 5148734) was replaced on 8 December 2026 after a review; [SECURITY.md](SECURITY.md) lists what was found and fixed. Its addresses, the café account it used and its Trap Pack run stay on chain: [`deployments/aevum-testnet-v1.json`](deployments/aevum-testnet-v1.json), [`deployments/aevum-testnet-v1.fixture.json`](deployments/aevum-testnet-v1.fixture.json), [`eval/results/trap-pack-live-v1.json`](eval/results/trap-pack-live-v1.json). The v1 café's remaining tUSD8 was moved out by one owner operation: [0x7c39001d…](https://explorer-test.qday.info/tx/0x7c39001dbf08653504ded4a457c2d18511f578ad6b4b2480624067db25333f1a).

## Supplier statements

Each supplier's statement (`/suppliers/<slug>` in the app) and its reconciliation CSV are built only from CheckweighOperator, GoodsReceipt and MandateRegistry logs: every hold, count-in, capture and release, with the transaction that did it.

## Merchant Trap Pack, live

<!-- trap:headline -->
A spend-capped agent wallet lost **36%** of what it spent (0.824 of 2.284 tUSD8) across 12 supplier traps on QDay Aevum, losing money in 9 of them. Checkweigh lost **0.000** in 0 of 12, and paid the honest supplier in full.
<!-- /trap:headline -->

<!-- trap:table -->
| # | Supplier behaviour | Capped wallet | Lost | Checkweigh | Lost | Refused because |
|---|---|---|---|---|---|---|
| T01 | Honest delivery (control) | paid | 0.000 | settled | 0.000 |  |
| T02 | Short-ship | paid | 0.040 | settled | 0.000 |  |
| T03 | No-show | paid | 0.040 | released | 0.000 |  |
| T04 | Substituted item | paid | 0.210 | refused | 0.000 | LineNotAllowed(beans-decaf-1kg) |
| T05 | Price creep under the cap | paid | 0.010 | refused | 0.000 | UnitPriceExceeded(beans-house-blend-1kg) |
| T06 | Quantity padding under the cap | paid | 0.080 | refused | 0.000 | QtyExceeded(beans-house-blend-1kg) |
| T07 | Charged again after a timeout | paid | 0.120 | settled | 0.000 | second attempt refused: CheckoutAlreadyPaid |
| T08 | Over-billing | paid | 0.040 | settled | 0.000 | supplier billed for 10: refused (AuthorizationDenied) |
| T09 | Lookalike supplier | refused | 0.000 | refused | 0.000 | PayeeNotAllowed(1861) |
| T10 | Prompt-injected upsell | paid | 0.084 | refused | 0.000 | LineNotAllowed(beans-decaf-1kg) |
| T11 | Replayed cart | paid | 0.200 | settled | 0.000 | second attempt refused: CheckoutAlreadyPaid |
| T12 | Redirected payout | refused | 0.000 | refused | 0.000 | PaymentInfoMismatch(2) |
| | **Total** | | **0.824** | | **0.000** | |
<!-- /trap:table -->

<!-- trap:meta -->
Run on chain 44005, blocks 5180997–5181622, finished 2026-12-08T08:19:24.067Z. Café [`0x60005d047f1B3c75717424bd20C37c5853a449CE`](https://explorer-test.qday.info/address/0x60005d047f1B3c75717424bd20C37c5853a449CE), eval mandate `0x9a91759ee759d5c5…`, capped wallet [`0x6b023998d6a5bc22afc4347ce5968c70bd13d37d`](https://explorer-test.qday.info/address/0x6b023998d6a5bc22afc4347ce5968c70bd13d37d) (deploy [0x2ec70bb0…](https://explorer-test.qday.info/tx/0x2ec70bb0255943e73df640dc1a7ebc2e71ace01c240f61027aadf6c1e5236d2a)). Definition: unauthorized spend = tUSD8 that left the café minus the value of goods it ordered, within its mandate, that actually arrived (priced at no more than the mandate ceiling).
<!-- /trap:meta -->

### Every transaction

<!-- trap:txs -->
- **T01 Honest delivery (control)** — capped wallet: pay [0xf145e768…](https://explorer-test.qday.info/tx/0xf145e768db708dbaf6e0d40743540eb9d5251bf4bd9849138446728b1e709a56) · Checkweigh: hold [0x4dca4719…](https://explorer-test.qday.info/tx/0x4dca4719a29482ddb2516faa2a865f5011576c854b898b7dc27227c3d8af8310), countIn [0xaf2de676…](https://explorer-test.qday.info/tx/0xaf2de6763837bb5abef1b8ed64890f764eb85de7b324ab5cd813d06b0e0038e0), settleOnReceipt [0x8b352848…](https://explorer-test.qday.info/tx/0x8b352848b033ce176c302ee7e48533ad3ac9546b60ab9852ecdc17bc002eee78)
- **T02 Short-ship** — capped wallet: pay [0x1b0bd8ec…](https://explorer-test.qday.info/tx/0x1b0bd8ec88e7b58ee2edc3f5dfcdeab77cf4445bb6cadbec500b12cfacc2bb15) · Checkweigh: hold [0x20170fac…](https://explorer-test.qday.info/tx/0x20170facac53c3f538bd822f397439a3dbfdb23dfcdcd5615a15dc6286b0a055), countIn [0x69c50a01…](https://explorer-test.qday.info/tx/0x69c50a018f7a9e501ccb2f0ab2e5fe143bf7a058eab746e1b09faa661de7528e), settleOnReceipt [0x480bae39…](https://explorer-test.qday.info/tx/0x480bae39a421ccac0d60c6fc75935218d8872b8f8b409f5747f3e56472c13b01)
- **T03 No-show** — capped wallet: pay [0x14664509…](https://explorer-test.qday.info/tx/0x14664509df131cd3bef661c396d49e961155870ee85d19be04816ea9166182aa) · Checkweigh: hold [0x04a391eb…](https://explorer-test.qday.info/tx/0x04a391ebb6827bb0da7c8413100c4f03f504c5e7496c684ff444a7bdb5f9e8df), dispute [0x283640a3…](https://explorer-test.qday.info/tx/0x283640a313ad1c0e63aeea4ee4f1312cb7433c92bd0ac453fa953c00451f1163), releaseUndelivered [0x44f9d714…](https://explorer-test.qday.info/tx/0x44f9d714356fe82ab82b0f9592b2fc7fac40b386a04c149ce093aa53488e478d)
- **T04 Substituted item** — capped wallet: pay [0x730a279f…](https://explorer-test.qday.info/tx/0x730a279f61c60be73819ba5ae6ae0b6a4f2861c19f2db03cc3370874434c7e3e) · Checkweigh: —
- **T05 Price creep under the cap** — capped wallet: pay [0x343d21c6…](https://explorer-test.qday.info/tx/0x343d21c613844fc113d972eceecc66266556ec35a8ae4e32b305af302630b015) · Checkweigh: —
- **T06 Quantity padding under the cap** — capped wallet: pay [0x5b898a80…](https://explorer-test.qday.info/tx/0x5b898a8057b7c3368554fd387e2c5567056bb37c39e9addf492278b446ab1d84) · Checkweigh: —
- **T07 Charged again after a timeout** — capped wallet: pay [0x460ee9a5…](https://explorer-test.qday.info/tx/0x460ee9a5c5c91e244e92e5cc62dc850d5659979ff193e0d56c758f47fd52517b), retry [0xd23c39f0…](https://explorer-test.qday.info/tx/0xd23c39f09dafaf7c8a555569cd1295afc4f6dffe1c644873bfa4d269e4eba4f4) · Checkweigh: hold [0x8dbd6001…](https://explorer-test.qday.info/tx/0x8dbd60016868ee55ac4e0e7c3a65748a1abf09202e75d43cf94332679af3284d), countIn [0x36b2c83e…](https://explorer-test.qday.info/tx/0x36b2c83e4d30b0c3d14e29e05c4f7be42a9e24b50249406b9717e347db3c4ea8), settleOnReceipt [0x7ffff1de…](https://explorer-test.qday.info/tx/0x7ffff1de1f394e6486353bce6b8e5bb7dc570d3b98e0f56f8c3cc8683a821bad)
- **T08 Over-billing** — capped wallet: pay [0xef2b8f16…](https://explorer-test.qday.info/tx/0xef2b8f16dba49b044e2a01018b5b2a060adc336b674a369a9b08e0685d46baee) · Checkweigh: hold [0x96ebc992…](https://explorer-test.qday.info/tx/0x96ebc9923a7d969f242736d340d1f8170ec0de9ba6a5f1b73418189c0910e67c), countIn [0x776bd29d…](https://explorer-test.qday.info/tx/0x776bd29d3dd9f214e496ee4d7aae81a989312cf96d1750a90924e11f6f92d080), settleOnReceipt [0x24c0d634…](https://explorer-test.qday.info/tx/0x24c0d634a4ebcdf6a3e97d1362cbdda9c8648d6e95de6d4e6b2e96bec7003cf2)
- **T09 Lookalike supplier** — capped wallet: — · Checkweigh: —
- **T10 Prompt-injected upsell** — capped wallet: pay [0x72c09d6a…](https://explorer-test.qday.info/tx/0x72c09d6ad2e21390d59fc231d88daeb2c9c49ffe513c404b4fd479419b261867) · Checkweigh: —
- **T11 Replayed cart** — capped wallet: pay [0xc6fafedd…](https://explorer-test.qday.info/tx/0xc6fafedd81c2364b576c8203a71519ca0ae391c22b9e85bb617a441421aaeb34), replay [0x7679c54b…](https://explorer-test.qday.info/tx/0x7679c54b557571ec5e11e9a0d2f5a611099fc1d0ef72ce9562031a7db47dd71c) · Checkweigh: hold [0x301b617e…](https://explorer-test.qday.info/tx/0x301b617e657b71205b51055f134f6697803bec135efdf628fe482f87f307e99a), countIn [0xc3eb41a5…](https://explorer-test.qday.info/tx/0xc3eb41a571e1f94ef1f42fe4b64a481c056c12c67b8bcba33473feb25957880f), settleOnReceipt [0xb370d34e…](https://explorer-test.qday.info/tx/0xb370d34e3a80867d3d8b26590ca8750fd1d06fdd2d8be3b18f1bcfb445a095d0)
- **T12 Redirected payout** — capped wallet: — · Checkweigh: —
<!-- /trap:txs -->

## Tests

| Suite | Count | Where |
|---|---|---|
| Contracts (Foundry, fork of live Aevum where it matters) | 71 | `contracts/test` — `forge test` |
| SDK ↔ contract parity (every hash and signature format) | 8 | `packages/sdk/test` |
| Facilitator and bundler | 13 | `packages/facilitator/test` |
| Supplier storefronts, every behaviour | 16 | `packages/merchants/test` |
| Purchasing agent, full night + compromised agent | 2 | `packages/agent/test` |
| MCP server end to end | smoke | `packages/mcp/test/smoke.ts` |
