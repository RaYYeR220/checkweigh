# Proof

Everything here is on QDay Aevum testnet (chain 44005) and opens in the explorer. `pnpm verify:onchain` re-checks all of it from a clean checkout in under a minute: contracts and verified sources, the hybrid account, the mandate, every Trap Pack transaction, plus two negative controls that must fail.

## Contracts (all source-verified on Blockscout)

<!-- contracts -->
| Contract | Address (verified source) |
|---|---|
| MandateRegistry — AP2 mandates, closed-mandate checks | [`0x62f0372410D0a1cf6E51A73CFef1c27dF4e4a295`](https://explorer-test.qday.info/address/0x62f0372410D0a1cf6E51A73CFef1c27dF4e4a295) |
| CheckweighOperator — x402 auth-capture operator, type "policy" | [`0x740f7A5F17009B65836B55b95a0b0473d0922620`](https://explorer-test.qday.info/address/0x740f7A5F17009B65836B55b95a0b0473d0922620) |
| CheckweighPolicy — budget, recurrence and capture rules | [`0x1fF83CFd69C39117833Ec65195eC6f3657723810`](https://explorer-test.qday.info/address/0x1fF83CFd69C39117833Ec65195eC6f3657723810) |
| GoodsReceipt — count-in receipts and disputes | [`0x6a0C514174c309c52CCc79FA14fD24396496D181`](https://explorer-test.qday.info/address/0x6a0C514174c309c52CCc79FA14fD24396496D181) |
| MandatePolicy — Kernel session-key policy | [`0xdC19a2f25484fa63f4398bFe8Db4eA619e813868`](https://explorer-test.qday.info/address/0xdC19a2f25484fa63f4398bFe8Db4eA619e813868) |
| HybridValidator — Kernel root, ECDSA + ML-DSA-65 | [`0xc1dC95B84740614a9F1C2112Ee9C3D17e01764f4`](https://explorer-test.qday.info/address/0xc1dC95B84740614a9F1C2112Ee9C3D17e01764f4) |
| MLDSA65Verifier — FIPS 204 verifier | [`0x70751E26940614D2EC84364cF6090be791651214`](https://explorer-test.qday.info/address/0x70751E26940614D2EC84364cF6090be791651214) |
| AuthCaptureEscrow — commerce-payments v1.1 (Shanghai build) | [`0x1ef36EFA3B258b2ff1780Aa9Ef839d0D7e57e1Cc`](https://explorer-test.qday.info/address/0x1ef36EFA3B258b2ff1780Aa9Ef839d0D7e57e1Cc) |
| ERC3009PaymentCollector | [`0x8c09b4f319e7D1FcEf772857693aed8bC355Bb05`](https://explorer-test.qday.info/address/0x8c09b4f319e7D1FcEf772857693aed8bC355Bb05) |
| ReputationRegistry — ERC-8004 reputation | [`0xB6a89BF39F6feEDD056D8117771b8C7268d33796`](https://explorer-test.qday.info/address/0xB6a89BF39F6feEDD056D8117771b8C7268d33796) |
| QDay AgentIdentity (ERC-8004 identity, existing) | [`0xF45E7f39Caba1d2055f613970575a7e7069636Be`](https://explorer-test.qday.info/address/0xF45E7f39Caba1d2055f613970575a7e7069636Be) |
| Kernel v3.1 factory / EntryPoint v0.7 (existing) | [`0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419`](https://explorer-test.qday.info/address/0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419) / [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) |
| tUSD8 (existing) | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
<!-- /contracts -->

## The café

<!-- cafe -->
- Café account (Kernel v3.1, hybrid post-quantum owner): [`0x9b7AB5625425C14100bd6bb1c9164d915E90B95d`](https://explorer-test.qday.info/address/0x9b7AB5625425C14100bd6bb1c9164d915E90B95d)
- Created, mandate registered and agent key installed in one owner user operation: [0xc9dd380c…](https://explorer-test.qday.info/tx/0xc9dd380c7294dbf766d67cf16b6eb7185524cab8e413b79cfc14452e410b72ad)
- Current demo mandate `0xf71aa909a74645d20d43f02fac2cf0e5f1b5ae6ba06a939d23cdd3f1c81ea6cd` (permission `0xf71aa909`), registered by [0x9fb4fa89…](https://explorer-test.qday.info/tx/0x9fb4fa892bb6029ba634ea12c518e767f4a76de85495547b4cd42226c4af90e6)
- Suppliers on QDay AgentIdentity: Harbour Roast #1858, Kowloon Dairy Co #1859, Pak Shing Paper #1860, Harbor Roast #1861; arbiter Kowloon Trade Mediation #1862
<!-- /cafe -->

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
Run on chain 44005, blocks 5148997–5149609, finished 2026-12-07T23:18:09.271Z. Café [`0x9b7AB5625425C14100bd6bb1c9164d915E90B95d`](https://explorer-test.qday.info/address/0x9b7AB5625425C14100bd6bb1c9164d915E90B95d), eval mandate `0xfdf5a29fc6c97f4f…`, capped wallet [`0x617d5d6b6768f5e392f2885a10939716094a72eb`](https://explorer-test.qday.info/address/0x617d5d6b6768f5e392f2885a10939716094a72eb) (deploy [0x63bdf035…](https://explorer-test.qday.info/tx/0x63bdf0356e44480ced91cd98b68f88b0f17bc74e084d2a2bc4c9c564dabff80a)). Definition: unauthorized spend = tUSD8 that left the café minus the value of goods it ordered, within its mandate, that actually arrived (priced at no more than the mandate ceiling).
<!-- /trap:meta -->

### Every transaction

<!-- trap:txs -->
- **T01 Honest delivery (control)** — capped wallet: pay [0x6e4dac0a…](https://explorer-test.qday.info/tx/0x6e4dac0a74a21fecabd0dfc1d7da842f8c8c0bcf4548ec2860e7fbf7abbf4c3e) · Checkweigh: hold [0x10ad62b5…](https://explorer-test.qday.info/tx/0x10ad62b5464741e2de9569f9768fa1014fd9d499aca645a79f012075ac075b02), countIn [0xf79373b2…](https://explorer-test.qday.info/tx/0xf79373b2756ccea7d939dbf70e9621ee672ddafd18adc6a9fbc5ab45e226001c), settleOnReceipt [0x8277fe61…](https://explorer-test.qday.info/tx/0x8277fe613ab5f0fcdb28864fc1ec1f224bacd2fe9e6174f04a934180ad0ed5e6)
- **T02 Short-ship** — capped wallet: pay [0x720be635…](https://explorer-test.qday.info/tx/0x720be635bc601a300bc515ddee90e3962e0463fb65f3221358498064cecd497f) · Checkweigh: hold [0x8f6ad72d…](https://explorer-test.qday.info/tx/0x8f6ad72d408f05aadbf8315a9873a912b4c350285e7f52b363b7ae701f9db878), countIn [0x949b466e…](https://explorer-test.qday.info/tx/0x949b466e93bc270871653ec38d604535d6c7d734e90b2b568e2d8a93d1af7113), settleOnReceipt [0xfe1cb7d4…](https://explorer-test.qday.info/tx/0xfe1cb7d484dc4e8e34a783e1b11359306ca557ffb5ddf605971d449850dee7b1)
- **T03 No-show** — capped wallet: pay [0x164a5c63…](https://explorer-test.qday.info/tx/0x164a5c63bb417b52a985046fb47d08ff14c0317fd395aef03413f4c049247ec4) · Checkweigh: hold [0x4a497f98…](https://explorer-test.qday.info/tx/0x4a497f98e45e3f60e8e5e6b4b9f9c51185e12f58cebae0bdea87e22c4ee29ada), dispute [0x0d6fa94b…](https://explorer-test.qday.info/tx/0x0d6fa94b6b2ebc78351b663a146bad5f5191c2185cbf19f5ac85bffa72c73f6a), releaseUndelivered [0x07853858…](https://explorer-test.qday.info/tx/0x07853858642e399fcf5bb119bc39205d05cc378aa9593d644ac461e1293a208d)
- **T04 Substituted item** — capped wallet: pay [0x819289f1…](https://explorer-test.qday.info/tx/0x819289f134e31e4304e3d36eac85527395c508c6a5911c6a9b285f148c89f52d) · Checkweigh: —
- **T05 Price creep under the cap** — capped wallet: pay [0x9b2576e4…](https://explorer-test.qday.info/tx/0x9b2576e4a7f76916944b74782888f843eecfee5406bab86e89a1b84abb3ed448) · Checkweigh: —
- **T06 Quantity padding under the cap** — capped wallet: pay [0x897c5d7e…](https://explorer-test.qday.info/tx/0x897c5d7e09646e6474026a4b43200c53b760dfec226983d4b288c8f2bdb04340) · Checkweigh: —
- **T07 Charged again after a timeout** — capped wallet: pay [0x2eec297d…](https://explorer-test.qday.info/tx/0x2eec297dcb580e4351e0a780419371b470b5c8c10fa9a36dc9d72c5093d99c62), retry [0xcaefc929…](https://explorer-test.qday.info/tx/0xcaefc9293dfb478d77f87adcfe130ade46ba8dfd03b4b1daaf39899623b0850c) · Checkweigh: hold [0x09a3dfb6…](https://explorer-test.qday.info/tx/0x09a3dfb6a8342eab4e2e5f7b10c5c58c33fb53e57c5522468d309865998da363), countIn [0xb00baee1…](https://explorer-test.qday.info/tx/0xb00baee1530d83ba4aa5fab401ec71721445d100a12bf0a043c7a3c8983ab81c), settleOnReceipt [0xa6ea754c…](https://explorer-test.qday.info/tx/0xa6ea754cc29eda3a0e46fb88f28ad15bc3ba5f681a09c0afb61263a39dc0e270)
- **T08 Over-billing** — capped wallet: pay [0x8d6ba505…](https://explorer-test.qday.info/tx/0x8d6ba505e734949f5449295ca6f4d8e74ded96cab7a4c8765b2459dc02864dd4) · Checkweigh: hold [0x56c68e11…](https://explorer-test.qday.info/tx/0x56c68e11c0608d5eb6262773963eb65c7ea6fd10cc91a769d4a42e5aadc19a6c), countIn [0xb85208e6…](https://explorer-test.qday.info/tx/0xb85208e6806bcfb55f599715a4e1a62989efff30cf64e7c4cadb88a99e1ebf74), settleOnReceipt [0x259a8b0d…](https://explorer-test.qday.info/tx/0x259a8b0d249652ec1e7e8f27406b8a683dc5d37247f8bdfe89cc593a0074f6bb)
- **T09 Lookalike supplier** — capped wallet: — · Checkweigh: —
- **T10 Prompt-injected upsell** — capped wallet: pay [0xb3942956…](https://explorer-test.qday.info/tx/0xb394295656ef3572eb11b3435b08e746a21d41906d3735f49ecaa071d889d658) · Checkweigh: —
- **T11 Replayed cart** — capped wallet: pay [0xa045049a…](https://explorer-test.qday.info/tx/0xa045049a6d70200f471b7adb04de9022eaad7a91b3c3bcbb54eefa1b5521293f), replay [0x5abc4737…](https://explorer-test.qday.info/tx/0x5abc4737e026b659d7e813ffd6acf8d98e8470c196bbc6a18c03a5c08b3e5784) · Checkweigh: hold [0x9d29100b…](https://explorer-test.qday.info/tx/0x9d29100b1a6e0bdc8c68ad0ba5ca05d3680483539dbb41d0ef7c42236aafb613), countIn [0xf41e7fcb…](https://explorer-test.qday.info/tx/0xf41e7fcbda068e192d926c810d816fa3b45ed25c4b1b48fab76b60ae35c6645d), settleOnReceipt [0xa1cee7b7…](https://explorer-test.qday.info/tx/0xa1cee7b7ea4f199364c1ea6b83194715ccb9f6a90f4cca28dd0b3cf1ebe694bd)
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
