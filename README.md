# Checkweigh

[![ci](https://github.com/RaYYeR220/checkweigh/actions/workflows/ci.yml/badge.svg)](https://github.com/RaYYeR220/checkweigh/actions/workflows/ci.yml)

**Your purchasing agent pays only for what arrived.**

<!-- trap:headline -->
A spend-capped agent wallet lost **36%** of what it spent (0.824 of 2.284 tUSD8) across 12 supplier traps on QDay Aevum, losing money in 9 of them. Checkweigh lost **0.000** in 0 of 12, and paid the honest supplier in full.
<!-- /trap:headline -->

At 1 a.m. the purchasing agent of Lantern Lane Café, a six-table café in Kowloon, reorders beans, oat milk and cups from three suppliers. By 7 a.m. the beans are two bags short, the cups never came, and one supplier tried to sell decaf as house blend. If the agent had a wallet with spend caps, the café has already paid for all of it. With Checkweigh, the café has paid for exactly what was counted in. Everything else was refused before any money moved, or came back in the same transaction.

**Live app:** https://checkweigh.vercel.app · **Demo video (3 min):** https://youtu.be/RXhCPvPWTtM · **DoraHacks:** https://dorahacks.io/build/53776 · **Proof:** [PROOF.md](PROOF.md) · **Review in 5 minutes:** [JUDGES.md](JUDGES.md) · **Check it yourself:** `pnpm verify:onchain`

---

## What it does

1. **The owner signs a mandate once.** It says which suppliers, which items, at most how many and at what unit price, the budget and orders per period, and when it expires. The mandate follows the AP2 v0.2 data model and is registered on-chain from the café's smart account.
2. **The agent orders overnight.** Each supplier signs its cart. The agent signs a closed mandate for that exact cart with a session key that can do nothing else. The order becomes a **hold** on tUSD8 (x402 `auth-capture`), not a payment.
3. **The delivery is counted in.** The supplier is paid for what arrived; the rest of the hold returns to the café in the same transaction. Nothing delivered and a dispute open means the whole hold returns.
4. **Anything outside the mandate never becomes a hold.** That covers a substituted item, a price above the ceiling, padded quantities, a lookalike supplier, a redirected payout, a replayed cart or a second charge for one cart. The contracts refuse it, whatever the agent was talked into.

## Why holds, not caps

Twelve supplier behaviours were run live on QDay Aevum testnet against two wallets with the same per-order limit and the same supplier allowlist. The first is the common agent-wallet design: a session key with spending caps that pays the invoice up front. The second is Checkweigh. Every figure is read from on-chain balances; the full run, with every transaction, is in [`eval/results/trap-pack-live.json`](eval/results/trap-pack-live.json).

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

Spend caps bound how much an agent can lose. Checkweigh decides it loses nothing it didn't agree to. The capped wallet is not a straw man: its allowlist stops the lookalike supplier and the redirected payout, just as Checkweigh does.

## What is new here

- **The x402 `auth-capture` "policy" operator, implemented.** The x402 spec reserves operator type `policy`, an operator contract that gates the escrow with read-only policy hooks, as a planned addition. `CheckweighOperator` + `CheckweighPolicy` are a working implementation: the salt binding, the receiver authorizer's EIP-712 consent and the expected balances are all checked on-chain; the policy adds budgets, recurrence and "capture ≤ counted-in value".
- **AP2 mandates a contract can enforce.** Open checkout and payment mandates are EIP-712 structs in `MandateRegistry`. A closed mandate is checked line by line against them, and turns into exactly one approved token authorization.
- **A session key that can only sign approved payments.** The agent's key is a Kernel v3.1 permission (the canonical ECDSA signer plus our `MandatePolicy`). It can't send a user operation, and it can't sign anything except a tUSD8 authorization the registry already approved for its mandate.
- **A post-quantum owner today.** The café account's root validator requires an ECDSA signature *and* an ML-DSA-65 (FIPS 204) signature on every owner operation, both verified on-chain, about 9.3M gas for the ML-DSA check. This is the hybrid account on QDay's roadmap, running on Aevum now.
- **Verified-delivery reputation.** Each settled order writes the supplier's fill rate (captured ÷ ordered) to an ERC-8004 reputation registry bound to QDay AgentIdentity, and the operator keeps the same record itself.
- **Reviewed, fixed, redeployed.** A review of the first deployment found one high, one medium and three low issues; each was reproduced in a test, fixed, and v2 replaced v1 on Aevum the same day. Findings, fixes and the tests that pin them: [SECURITY.md](SECURITY.md).

## How it works

```mermaid
sequenceDiagram
  autonumber
  participant O as Owner (hybrid ECDSA + ML-DSA-65)
  participant A as Café account (Kernel v3.1)
  participant G as Purchasing agent (session key)
  participant S as Supplier (ERC-8004 identity)
  participant F as Facilitator (x402)
  participant R as MandateRegistry
  participant X as CheckweighOperator + Policy
  participant E as AuthCaptureEscrow
  O->>A: one user operation: register mandate + install agent permission
  G->>S: POST /checkout
  S-->>G: 402 PAYMENT-REQUIRED (auth-capture, policy operator) + signed cart (AP2)
  G->>G: check cart against the mandate
  G->>S: PAYMENT-SIGNATURE (closed mandate + tUSD8 authorization via ERC-1271)
  S->>F: /settle
  F->>R: present(closed mandate, cart) — line-by-line checks, approve one digest
  F->>X: authorize — policy: budget, orders, binding
  X->>E: hold tUSD8 (collector → receiveWithAuthorization → Kernel 1271 → MandatePolicy)
  G->>F: count-in receipt (8 of 10 arrived)
  F->>X: settleOnReceipt
  X->>E: capture 1.60 → supplier · void the rest → café
  X->>X: ERC-8004 fill-rate feedback
```

## Built on QDay

| QDay / Aevum piece | How Checkweigh uses it |
|---|---|
| ERC-4337 EntryPoint v0.7 + ZeroDev Kernel v3.1 (canonical deployments on Aevum) | The café is a Kernel account; the owner's operations go through our bundler; the agent is a Kernel permission |
| Kernel ECDSA signer `0x6A6F…` | Session-key signer of the agent's permission, paired with `MandatePolicy` |
| tUSD8 (FiatToken v2.2, EIP-3009 with ERC-1271) | Every hold is a `receiveWithAuthorization` signed through the Kernel account |
| QDay AgentIdentity (ERC-8004 identity) | Suppliers, the arbiter and payee checks; the reputation registry is bound to it |
| x402 (QDay's agent payment rail) | `auth-capture` scheme, operator type `policy`, with an `ap2` extension carrying cart and mandate |
| Post-quantum roadmap (hybrid ECDSA + ML-DSA-65) | Implemented as a Kernel root validator, verified on-chain |

### API examples

Quote a cart (the storefront answers `402` with x402 requirements and the signed cart):

```bash
curl -s -X POST https://checkweigh.vercel.app/api/merchants/harbour-roast/checkout \
  -H 'content-type: application/json' \
  -d '{"lines":[{"sku":"beans-house-blend-1kg","qty":10}],"payer":"0x60005d047f1B3c75717424bd20C37c5853a449CE","mandateId":"<mandate id>"}'
```

Pay it from code (the agent's half of x402, from `@checkweigh/sdk`):

```ts
const { payload } = await buildPaymentPayload({ paymentRequired, account, mandateId, permissionId, agent, deployment, now });
await fetch(checkoutUrl, { method: 'POST', headers: { 'PAYMENT-SIGNATURE': encodeHeader(payload) }, body });
```

Use it from any MCP client:

```json
{ "mcpServers": { "checkweigh": { "command": "npx", "args": ["tsx", "packages/mcp/src/server.ts"],
  "env": { "CHECKWEIGH_API_URL": "https://checkweigh.vercel.app/api", "AGENT_KEY": "<your café's agent key>" } } } }
```

Tools: `checkweigh_mandate`, `checkweigh_catalog`, `checkweigh_buy`, `checkweigh_count_in`, `checkweigh_close`, `checkweigh_status`.

## Repository

| Path | What it is |
|---|---|
| `contracts/` | Foundry (Solidity 0.8.37, EVM Shanghai). Registry, operator, policy, receipts, session-key policy, hybrid validator, vendored escrow and ML-DSA verifier, baseline wallet. 83 tests, most on a fork of live Aevum. |
| `packages/sdk` | Typed AP2 mandates, x402 `auth-capture` payloads, Kernel and ML-DSA helpers, ABIs. Hashes and the fixed payment terms checked against the contracts (9 parity tests). |
| `packages/facilitator` | x402 facilitator (`/supported`, `/verify`, `/settle`, lifecycle relays, count-in and close-out) and an ERC-4337 bundler (13 tests). |
| `packages/merchants` | Supplier storefronts selling through holds, with behaviours that try to cheat (16 tests). |
| `packages/agent` | The café's purchasing agent: plan (language model optional), pre-checks, x402 payment with idempotent retries, count-in, settle (2 fork tests). |
| `packages/mcp` | MCP server. |
| `apps/web` | Landing, the live app (run a night, be the supplier), supplier statements with a reconciliation CSV, and the proof page (17 tests). |
| `eval/` | Merchant Trap Pack. |
| `scripts/` | Bootstrap, local server, `verify:onchain`, docs rendering. |

## Run it

```bash
pnpm install
# a local fork of Aevum testnet
anvil --fork-url https://rpc-test.qday.info --fork-block-number 5130000 --hardfork shanghai --port 8547 --block-time 1
# deploy and set up the café (keys from your environment, see .env.example)
cd contracts && DEPLOYER_KEY=… FEE_RECEIVER=… DEPLOYMENT_NAME=local forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8547 --broadcast && cd ..
MODE=local RPC_URL=http://127.0.0.1:8547 DEPLOYMENT=deployments/local.json pnpm bootstrap
# the Trap Pack, a local API, the tests
MODE=local RPC_URL=http://127.0.0.1:8547 DEPLOYMENT=deployments/local.json pnpm trap-pack
RPC_URL=http://127.0.0.1:8547 DEPLOYMENT=deployments/local.json DEMO_DELIVERY_SECONDS=30 pnpm serve
cd contracts && forge test
```

| Variable | Used by | Meaning |
|---|---|---|
| `AEVUM_RPC_URL` / `RPC_URL` | all | Aevum RPC (`https://rpc-test.qday.info`) or a local fork |
| `DEPLOYMENT` | scripts | deployment JSON (`deployments/aevum-testnet.json`) |
| `FACILITATOR_KEY` | facilitator, bundler | relayer that pays gas for holds, receipts and owner operations |
| `OWNER_KEY`, `OWNER_PQ_SEED` | bootstrap | café owner: ECDSA key and ML-DSA-65 seed (32 bytes) |
| `AGENT_KEY` | agent, MCP | the café's session key |
| `MERCHANT_BEANS_KEY`, `MERCHANT_MILK_KEY`, `MERCHANT_CUPS_KEY`, `MERCHANT_TRAP1_KEY`, `MERCHANT_TRAP2_KEY` | storefronts | supplier and arbiter signing keys |
| `TREASURY_KEY` | live bootstrap | funds gas and tUSD8 |
| `VENICE_API_KEY` | agent (optional) | language-model planner |
| `DEMO_DELIVERY_SECONDS` | storefronts | demo clock for promised delivery |

## Testnet deployment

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

<!-- cafe -->
- Café account (Kernel v3.1, hybrid post-quantum owner): [`0x60005d047f1B3c75717424bd20C37c5853a449CE`](https://explorer-test.qday.info/address/0x60005d047f1B3c75717424bd20C37c5853a449CE)
- Created, mandate registered and agent key installed in one owner user operation: [0x137421d5…](https://explorer-test.qday.info/tx/0x137421d5ca64923463057e7ec15357b9f84a4800157ce18c14101bc39e469ec9)
- Current demo mandate `0xa769f42df550184e2379c1e2601b15f0a6b5459443de41472706d3508249b918` (permission `0xa769f42d`), registered in that operation
- Suppliers on QDay AgentIdentity: Harbour Roast #1858, Kowloon Dairy Co #1859, Pak Shing Paper #1860, Harbor Roast #1861; arbiter Kowloon Trade Mediation #1862
<!-- /cafe -->

## Honest limits

- Suppliers and deliveries are simulated businesses run by this repository; amounts are demo-scale tUSD8 (real prices ÷ 1,000). See [MOCKS.md](MOCKS.md).
- AP2 mandates are proven with EIP-712 signatures instead of SD-JWT, so a contract can verify them. See [CLAIMS.md](CLAIMS.md).
- The agent's session key is ECDSA (short-lived, mandate-bound); the post-quantum signature covers every owner operation.
- If the café's agent stays silent past the acceptance window without counting in or disputing, the supplier may take the hold. That is the supplier's protection, and the agent counts in or disputes at the delivery date.
- The escrow lives at an Aevum-specific address (Shanghai build), not the canonical x402 address; see [FEEDBACK.md](FEEDBACK.md).
- The ML-DSA verifier is vendored, unaudited research code (tested upstream against NIST vectors, and here against `@noble/post-quantum`). Our own contracts have been reviewed ([SECURITY.md](SECURITY.md)) but not professionally audited.

## License

MIT. Third-party code and licenses: [NOTICE.md](NOTICE.md). Porting notes: [contracts/PORTING.md](contracts/PORTING.md). Developer feedback and upstream findings: [FEEDBACK.md](FEEDBACK.md).
