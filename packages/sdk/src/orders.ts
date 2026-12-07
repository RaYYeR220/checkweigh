import { type Address, type Hex, type LocalAccount } from 'viem';
import { AEVUM, type Deployment } from './chain.js';
import { bindSalt, checkoutHash, fundingDigest } from './hash.js';
import { kernelWrappedHash, permissionSignature } from './kernel.js';
import {
  captureTypes,
  checkoutTypes,
  checkweighDomain,
  disputeTypes,
  goodsReceiptTypes,
  operatorDomain,
  paymentMandateTypes,
  receiptsDomain,
  voidTypes,
} from './typedData.js';
import { checkoutTotal, sortLines, type Checkout, type Line, type PaymentInfo, type PaymentMandate } from './types.js';

/** Max Checkweigh fee the registry accepts, in basis points. */
export const MAX_FEE_BPS = 50;

export function buildCheckout(args: {
  merchantId: bigint;
  orderRef: Hex;
  lines: Line[];
  deliverBy: number;
  expiresAt: number;
}): Checkout {
  const lines = sortLines(args.lines);
  return { ...args, lines, total: checkoutTotal(lines) };
}

export function buildPaymentMandate(mandateId: Hex, checkout: Checkout, issuedAt: number): PaymentMandate {
  return {
    mandateId,
    checkoutHash: checkoutHash(checkout),
    payeeId: checkout.merchantId,
    amount: checkout.total,
    issuedAt,
  };
}

/**
 * The escrow PaymentInfo for a closed mandate — every field the registry checks.
 * preApprovalExpiry = now + maxTimeoutSeconds (≤ checkout.expiresAt);
 * authorizationExpiry = deliverBy + acceptanceWindow + captureGrace.
 */
export function buildPaymentInfo(args: {
  deployment: Pick<Deployment, 'checkweighOperator' | 'checkweighPolicy' | 'feeReceiver'>;
  payer: Address;
  merchantWallet: Address;
  checkout: Checkout;
  paymentMandateHash: Hex;
  acceptanceWindow: number;
  now: number;
  maxTimeoutSeconds?: number;
  captureGrace?: number;
  refundWindow?: number;
  maxFeeBps?: number;
}): PaymentInfo {
  const preApprovalExpiry = Math.min(args.now + (args.maxTimeoutSeconds ?? 600), args.checkout.expiresAt);
  const authorizationExpiry = args.checkout.deliverBy + args.acceptanceWindow + (args.captureGrace ?? 2 * 86_400);
  return {
    operator: args.deployment.checkweighOperator,
    payer: args.payer,
    receiver: args.merchantWallet,
    token: AEVUM.tUSD8,
    maxAmount: args.checkout.total,
    preApprovalExpiry,
    authorizationExpiry,
    refundExpiry: authorizationExpiry + (args.refundWindow ?? 7 * 86_400),
    minFeeBps: 0,
    maxFeeBps: args.maxFeeBps ?? MAX_FEE_BPS,
    feeReceiver: args.deployment.feeReceiver,
    salt: bindSalt(args.merchantWallet, args.deployment.checkweighPolicy, BigInt(args.paymentMandateHash)),
  };
}

// ── signatures ──────────────────────────────────────────────────────────

/** Merchant signs the cart (AP2 checkout payload) in the Checkweigh domain. */
export const signCheckout = (merchant: LocalAccount, registry: Address, checkout: Checkout) =>
  merchant.signTypedData({ domain: checkweighDomain(registry), types: checkoutTypes, primaryType: 'Checkout', message: checkout });

/** Agent signs the closed payment mandate with its session key. */
export const signPaymentMandate = (agent: LocalAccount, registry: Address, pm: PaymentMandate) =>
  agent.signTypedData({
    domain: checkweighDomain(registry),
    types: paymentMandateTypes,
    primaryType: 'PaymentMandate',
    message: pm,
  });

/** Agent authorizes the tUSD8 hold through its Kernel permission (ERC-1271). */
export async function signFunding(args: {
  agent: LocalAccount;
  account: Address;
  permissionId: Hex;
  paymentInfo: PaymentInfo;
  deployment: Pick<Deployment, 'erc3009Collector' | 'authCaptureEscrow'>;
}): Promise<Hex> {
  if (!args.agent.sign) throw new Error('agent account cannot sign raw hashes');
  const digest = fundingDigest(args.paymentInfo, args.deployment.erc3009Collector, args.deployment.authCaptureEscrow);
  const ecdsa = await args.agent.sign({ hash: kernelWrappedHash(args.account, digest) });
  return permissionSignature(args.permissionId, ecdsa);
}

/** Agent (or arbiter) counts a delivery in. */
export const signReceipt = (signer: LocalAccount, receipts: Address, paymentInfoHash: Hex, receivedQty: number[], seq: number) =>
  signer.signTypedData({
    domain: receiptsDomain(receipts),
    types: goodsReceiptTypes,
    primaryType: 'GoodsReceipt',
    message: { paymentInfoHash, receivedQty, seq },
  });

export const signDispute = (agent: LocalAccount, receipts: Address, paymentInfoHash: Hex, reason: Hex) =>
  agent.signTypedData({
    domain: receiptsDomain(receipts),
    types: disputeTypes,
    primaryType: 'Dispute',
    message: { paymentInfoHash, reason },
  });

/** Merchant (receiver authorizer) consents to a relayed capture. */
export const signCapture = (
  merchant: LocalAccount,
  operator: Address,
  m: {
    paymentInfoHash: Hex;
    amount: bigint;
    feeAmount: bigint;
    feeReceiver: Address;
    expectedCapturableAmount: bigint;
    expectedRefundableAmount: bigint;
  },
) => merchant.signTypedData({ domain: operatorDomain(operator), types: captureTypes, primaryType: 'Capture', message: m });

export const signVoid = (merchant: LocalAccount, operator: Address, paymentInfoHash: Hex) =>
  merchant.signTypedData({ domain: operatorDomain(operator), types: voidTypes, primaryType: 'Void', message: { paymentInfoHash } });

