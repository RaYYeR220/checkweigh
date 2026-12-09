# Review Checkweigh in five minutes

The 3-minute demo video, shot on the live app: https://youtu.be/RXhCPvPWTtM · DoraHacks: https://dorahacks.io/build/53776

1. **Open the live app:** https://checkweigh.vercel.app/app. You need no wallet, no keys and no tokens.
   - Press **Run tonight's orders**. Watch three orders become holds, the deliveries get counted in, and the settlements pay for 8 of 10 bags, 24 of 24 cartons and 0 of 10 sleeves, with the rest returning to the café. Every step links to its transaction on the Aevum explorer.
   - In **Be the supplier**, try to cheat: bill for 10 when 8 arrived, swap the item, raise the price, pad the quantity, send the same cart twice, ask to be paid at a new wallet, or sell as the lookalike Harbor Roast. Each attempt is a real on-chain attempt, and the refusal reason comes from the contract.
   - Open **Suppliers** → Harbour Roast: every order held, counted in, paid and returned, each with its transaction on the explorer. **Download CSV** gives the same rows in base units, built from on-chain logs only.
   - Switch on **compromised agent**: the agent then signs whatever it is offered, and the chain still refuses.
2. **Check the numbers yourself:** `pnpm install && pnpm verify:onchain`. It confirms all ten contracts are source-verified, the café account is a hybrid (ECDSA + ML-DSA-65) Kernel account, the mandate is active, and all Trap Pack transactions succeeded. It also runs two negative controls that must fail.
3. **The headline result:** [PROOF.md](PROOF.md) has the Merchant Trap Pack table and every transaction behind it.

<!-- trap:headline -->
A spend-capped agent wallet lost **36%** of what it spent (0.824 of 2.284 tUSD8) across 12 supplier traps on QDay Aevum, losing money in 9 of them. Checkweigh lost **0.000** in 0 of 12, and paid the honest supplier in full.
<!-- /trap:headline -->

4. **What's new under the hood:** in [README.md](README.md), read "What is new here", then:
   - `contracts/src/x402/CheckweighOperator.sol`: the x402 auth-capture "policy" operator;
   - `contracts/src/mandates/MandateRegistry.sol`: AP2 mandates checked on-chain;
   - `contracts/src/kernel/HybridValidator.sol`: the post-quantum owner.
5. **What is simulated:** [MOCKS.md](MOCKS.md). **What we claim and don't:** [CLAIMS.md](CLAIMS.md). **What a review of v1 found and how v2 fixed it:** [SECURITY.md](SECURITY.md). **What we hit on QDay and upstream:** [FEEDBACK.md](FEEDBACK.md).

Rubric map: [CHALLENGE_CHECKLIST.md](CHALLENGE_CHECKLIST.md).
