import type { Address, Hex, LocalAccount } from 'viem';
import type { Deployment } from './chain.js';
import { bindSalt, fundingAuthorization, paymentMandateHash, toBytes32Hex } from './hash.js';
import { buildPaymentMandate, signFunding, signPaymentMandate } from './orders.js';
import type { PaymentInfo } from './types.js';
import { checkoutFromJson, paymentMandateToJson, type PaymentPayload, type PaymentRequired } from './x402.js';

/**
 * The buying agent's half of x402 `auth-capture`: close the mandate for the quoted cart and authorize the hold
 * with the agent's session key. Pure: no network. `issuedAt` varies the closed mandate (a fresh signature over
 * the same cart) — callers that retry after a timeout must resend the original payload instead.
 */
export async function buildPaymentPayload(args: {
  paymentRequired: PaymentRequired;
  account: Address;
  mandateId: Hex;
  permissionId: Hex;
  agent: LocalAccount;
  deployment: Pick<Deployment, 'chainId' | 'erc3009Collector' | 'authCaptureEscrow' | 'mandateRegistry'>;
  /** chain time (seconds) */
  now: number;
  issuedAt?: number;
  method?: string;
}): Promise<{ payload: PaymentPayload; paymentInfo: PaymentInfo; paymentMandateHash: Hex }> {
  const pr = args.paymentRequired;
  const req = pr.accepts[0];
  const ap2 = pr.extensions?.ap2;
  if (!req || !ap2) throw new Error('payment requirements carry no AP2 checkout');
  const checkout = checkoutFromJson(ap2.checkout);
  const pm = buildPaymentMandate(args.mandateId, checkout, args.issuedAt ?? args.now);
  const pmHash = paymentMandateHash(pm);
  const paymentInfo: PaymentInfo = {
    operator: req.extra.captureAuthorizer,
    payer: args.account,
    receiver: req.payTo,
    token: req.asset,
    maxAmount: BigInt(req.amount),
    preApprovalExpiry: checkout.expiresAt, // fixed by the registry: the cart's own expiry
    authorizationExpiry: req.extra.captureDeadline,
    refundExpiry: req.extra.refundDeadline,
    minFeeBps: req.extra.minFeeBps,
    maxFeeBps: req.extra.maxFeeBps,
    feeReceiver: req.extra.feeRecipient,
    salt: bindSalt(req.extra.receiverAuthorizer, req.extra.policy, BigInt(pmHash)),
  };
  const auth = fundingAuthorization(paymentInfo, args.deployment.erc3009Collector, args.deployment.authCaptureEscrow, args.deployment.chainId);
  const signature = await signFunding({
    agent: args.agent,
    account: args.account,
    permissionId: args.permissionId,
    paymentInfo,
    deployment: args.deployment,
  });
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: { url: pr.resource.url, method: args.method ?? 'POST' },
    accepted: req,
    payload: {
      authorization: {
        from: auth.from,
        to: auth.to,
        value: auth.value.toString(),
        validAfter: '0',
        validBefore: auth.validBefore.toString(),
        nonce: auth.nonce,
      },
      signature,
      salt: toBytes32Hex(paymentInfo.salt),
      saltNonce: pmHash,
    },
    extensions: {
      ap2: {
        vct: 'mandate.payment.1',
        paymentMandate: paymentMandateToJson(pm),
        agentSignature: await signPaymentMandate(args.agent, args.deployment.mandateRegistry, pm),
        checkout: ap2.checkout,
        merchantSignature: ap2.merchantSignature,
      },
    },
  };
  return { payload, paymentInfo, paymentMandateHash: pmHash };
}
