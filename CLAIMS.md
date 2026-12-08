# Claims

Every public statement about Checkweigh, the evidence behind it and how to reproduce it.

**Tiers:** VERIFIED-LIVE: on Aevum testnet, open the link. REPRODUCIBLE: a command in this repo reproduces it. MODELED: a design statement, not measured. NOT-CLAIMED: things we deliberately do not claim.

| Claim | Tier | Evidence | Reproduce |
|---|---|---|---|
| Across 12 supplier traps, a spend-capped agent wallet lost money in 9 and Checkweigh in none | VERIFIED-LIVE | [`eval/results/trap-pack-live.json`](eval/results/trap-pack-live.json), every tx listed in [PROOF.md](PROOF.md) | `pnpm trap-pack` (local fork) · `pnpm verify:onchain` |
| The supplier is paid only up to the value counted in | VERIFIED-LIVE | T02/T08 settlements in PROOF.md; `CheckweighPolicy.capturable` | `forge test --match-test test_supplierCannotCaptureMoreThanCountedIn` |
| Substitutions, price creep, padded quantities, lookalike payees, redirected payouts are refused before money moves | VERIFIED-LIVE | T04/T05/T06/T09/T12 refusals with their revert reasons | `forge test --match-path test/MandateRegistry.t.sol` |
| A merchant-signed cart can be paid once per account, whatever mandate signature comes with it | VERIFIED-LIVE | T07/T11 ("second attempt refused: CheckoutAlreadyPaid") | `forge test --match-test test_sameCartCannotBePaidTwice` |
| Every payment term (expiries, fee) is fixed by the mandate and the cart, so a closed mandate funds exactly one payment | REPRODUCIBLE | `MandateRegistry.paymentInfoFor`; SDK parity test | `forge test --match-test test_everyPaymentInfoTermIsFixed` |
| No hold can be locked by a far-off delivery date; revoking the mandate revokes the agent's count-in; an arbiter's ruling cannot be raced | REPRODUCIBLE | [SECURITY.md](SECURITY.md) | `forge test --match-path test/SettlementEdges.t.sol` |
| Every finding of the v1 review is fixed in the live (v2) deployment | VERIFIED-LIVE | [SECURITY.md](SECURITY.md); v1 addresses in `deployments/aevum-testnet-v1.json` | `pnpm verify:onchain` (checks the v2 sources) |
| The agent's session key cannot send user operations or sign anything but registry-approved tUSD8 authorizations | REPRODUCIBLE | `MandatePolicy.sol` | `forge test --match-path test/MandatePolicy.t.sol` (fork of live Kernel v3.1) |
| Every owner operation needs ECDSA **and** ML-DSA-65, verified on-chain | VERIFIED-LIVE | café setup user operation (11.4M gas) in PROOF.md; `HybridValidator` | `forge test --match-path test/HybridValidator.t.sol` |
| ML-DSA-65 verification costs ~9.3M gas on Aevum | REPRODUCIBLE | `test_verifierAcceptsFips204Signature` gas log | `forge test --match-test test_verifierAcceptsFips204Signature -vv` |
| SDK hashes and signatures match the contracts byte for byte | REPRODUCIBLE | `packages/sdk/test/contract-parity.test.ts` | see file header |
| First implementation of the x402 `auth-capture` operator type "policy" | REPRODUCIBLE | the spec marks the type as a planned addition; a GitHub code search for `ICaptureAuthorizer` on 2026-12-07 returned only the spec and its mirrors | `gh search code ICaptureAuthorizer` · `contracts/src/x402/` |
| Kernel v3.1–v3.3 drops per-policy signature data in the ERC-1271 permission path | REPRODUCIBLE | [FEEDBACK.md](FEEDBACK.md) | `forge test --match-path test/KernelPolicyDataFinding.t.sol` |
| Supplier fill rates are recorded on every settlement of a funded hold: in the operator (`fillRecordOf`) and in an ERC-8004 reputation registry | VERIFIED-LIVE | `Closed` events on CheckweighOperator, `NewFeedback` on the ReputationRegistry | `forge test --match-test test_operatorKeepsTheSuppliersFillRecord` |
| Supplier statements and their reconciliation CSV come from on-chain logs only | REPRODUCIBLE | `/suppliers/<slug>`, `apps/web/lib/server/statement.ts` | `pnpm --filter @checkweigh/web test` |

## NOT-CLAIMED

- That suppliers, deliveries or the café are real businesses (they are simulated; see [MOCKS.md](MOCKS.md)).
- That AP2 mandates here are SD-JWT credentials: they follow the AP2 v0.2 data model and are proven with EIP-712 signatures.
- That the agent's session key is post-quantum (it is ECDSA, bound to one mandate).
- That the vendored ML-DSA verifier or our contracts are professionally audited (our contracts were reviewed; see [SECURITY.md](SECURITY.md)).
- That the escrow is the canonical x402 deployment (it is an Aevum-specific Shanghai build of the same audited code).
- That the language-model planner is required: it only proposes; every limit is enforced by contracts.
