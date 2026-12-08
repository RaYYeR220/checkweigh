# Security

## What the v1 review found, and what changed in v2

On 8 December 2026 the first deployment (v1) was reviewed against these threats:

- a compromised agent key;
- a cheating supplier;
- a faulty or hostile relayer;
- arbiter abuse;
- replay across mandates, accounts and chains;
- period and budget accounting;
- settlement timing;
- EIP-712 and ERC-1271 correctness;
- the hybrid validator;
- reentrancy.

Each finding below was reproduced with a Foundry test on a fork of Aevum before it was fixed. v1 was retired the same day:

- its café account was emptied by owner operation [0x7c39001d…](https://explorer-test.qday.info/tx/0x7c39001dbf08653504ded4a457c2d18511f578ad6b4b2480624067db25333f1a);
- v2 was deployed and source-verified;
- the Merchant Trap Pack was run again on v2.

v1's addresses and transactions stay on chain: [`deployments/aevum-testnet-v1.json`](deployments/aevum-testnet-v1.json) and [`eval/results/trap-pack-live-v1.json`](eval/results/trap-pack-live-v1.json).

### High: a far-off delivery date could lock the café's hold

**What could happen:** nothing capped a cart's delivery date. A supplier on the mandate could quote a delivery 100 years out. The hold then stayed locked until the café paid in full or an arbiter ruled.

**Fix:**
- `present` refuses a delivery date more than 30 days ahead (`DeliveryTooFar`).
- A mandate's acceptance window is capped at 30 days.
- The capture deadline is fixed at delivery date + window + 2 days. After it, the café can reclaim the hold.

**Tests:** `test_cartCannotPushDeliveryPastTheMaximumLead`, `test_registerRefusesAnUnboundedAcceptanceWindow`.

### Medium: anyone could make the café's signed cart unpayable

**What could happen:** a stranger could present the café's cart first and burn it. There were two ways:
- under the stranger's own mandate, because carts were payable once globally;
- with the café's own signatures but different expiry or fee fields.

Either way the café's own payment then failed. No money moved.

**Fix:**
- A cart is payable once per paying account.
- Every PaymentInfo field is fixed by the mandate and the cart (`paymentInfoFor`). So a closed mandate funds exactly one payment, and presenting it again, by anyone, is a no-op.

**Tests:** `test_someoneElsesMandateCannotBurnTheCafesCart`, `test_everyPaymentInfoTermIsFixed`, `test_presentTwiceIsANoOp`.

### Low: settlement timing races

**What could happen:**
- A zero count-in posted after the acceptance window could undo "silence counts as delivery".
- After a dispute, a release in the same block could pre-empt the arbiter's ruling.

**Fix:**
- No count-in after the window (`ReceiptWindowClosed`).
- When the mandate names an arbiter, a disputed order stays open until the window ends: the counted-in part is paid and the rest stays held for the ruling.

**Tests:** `test_noCountInAfterTheWindowClosed`, `test_disputeWithArbiterWaitsForTheRuling`, `test_partialCountInUnderDisputeStaysOpenForTheArbiter`, `test_unansweredDisputeIsReleasedWhenTheWindowCloses`.

### Low: revoking the mandate left the agent's count-in rights

**What could happen:** after the owner revoked the mandate, a leaked agent key could still count a delivery in and get the supplier paid in full.

**Fix:**
- Revoking the mandate revokes the agent's receipts (`AgentRevoked`).
- A count-in posted by the account itself is final.

**Tests:** `test_revokedAgentCannotCountIn`, `test_accountCountInCannotBeOverriddenByTheAgent`.

### Low: the fill-rate record could be skipped or polluted

**What could happen:**
- A supplier that approves the operator on its own ERC-8004 identity makes the reputation registry refuse the entry as self-feedback, so no fill rate was ever written for it.
- An order that was presented but never funded could be closed with a fill rate of 0.

**Fix:**
- Only funded holds can be closed.
- The operator keeps each supplier's fill record itself (`fillRecordOf`). The ERC-8004 entry is written as well.

**Tests:** `test_unfundedOrderCannotBeClosed`, `test_operatorKeepsTheSuppliersFillRecord`.

### Informational

- **The fee:** it could be anywhere from 0 to 0.5%. It is now fixed at 0.5% (`FEE_BPS`).
- **The capture deadline:** one equal to the window's end made the supplier's silence claim impossible. It now has a 2-day grace after the window.

Run all of the above with:

```bash
cd contracts && forge test --match-path test/SettlementEdges.t.sol
```

## Checked and found sound

**The funding signature**
- The approved digest pins every PaymentInfo field, the collector and the payer.
- Only the collector can call `receiveWithAuthorization`, and only the operator can call the escrow.
- Instant charges are refused.

**MandatePolicy**
- The session key never validates a user operation.
- It signs only for tUSD8, only while the mandate is active, and only a digest the registry approved for that exact mandate and account.
- Uninstalling the permission or revoking the mandate stops it.

**Capture limits**
- On every capture path, a supplier can never capture more than was counted in.
- Receipts cannot exceed the order or go backwards (only the arbiter can lower one), and stale sequence numbers are rejected.

**Budget, order counts and timing**
- The budget and order-count check happens in the same transaction as the deduction.
- A release credits the period the hold was placed in.
- The timing boundaries leave no gap and no overlap.

**Reentrancy**
- The escrow and the operator are guarded, and tUSD8 has no callbacks.
- The policy hooks accept calls only from the operator.

**EIP-712**
- Type strings and array encodings are correct.
- Every domain binds the chain ID and the verifying contract.

**HybridValidator**
- ECDSA and ML-DSA-65 are both required, for owner user operations and for ERC-1271.
- The signature length is fixed, an empty owner is rejected, and the key is stored per account and installed once.
- The signing context is bound.

## Not audited

Neither these contracts nor the vendored ML-DSA verifier have had a professional audit. They run on a testnet with test tokens. Please report anything you find as a GitHub issue.
