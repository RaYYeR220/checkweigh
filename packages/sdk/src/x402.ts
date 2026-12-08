import type { Address, Hex } from 'viem';
import { FEE_BPS } from './terms.js';
import { AEVUM, type Deployment } from './chain.js';
import { bindSalt, toBytes32Hex } from './hash.js';
import type { Checkout, PaymentInfo, PaymentMandate } from './types.js';

/**
 * x402 v2, scheme `auth-capture`, EVM binding, operatorType "policy" — with an `ap2` extension that carries the
 * merchant-signed cart (in the 402) and the agent-signed closed mandate (in the payment).
 */
export const X402_VERSION = 2 as const;
export const HEADER_PAYMENT_REQUIRED = 'PAYMENT-REQUIRED';
export const HEADER_PAYMENT_SIGNATURE = 'PAYMENT-SIGNATURE';
export const HEADER_PAYMENT_RESPONSE = 'PAYMENT-RESPONSE';

export interface AuthCaptureExtra {
  name: string;
  version: string;
  authCaptureEscrow: Address;
  captureAuthorizer: Address;
  operatorType: 'policy';
  receiverAuthorizer: Address;
  policy: Address;
  paymentFlow: 'escrow';
  captureMode: 'deferred';
  captureDeadline: number;
  refundDeadline: number;
  minFeeBps: number;
  maxFeeBps: number;
  feeRecipient: Address;
  assetTransferMethod: 'eip3009';
}

export interface PaymentRequirements {
  scheme: 'auth-capture';
  network: string;
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: AuthCaptureExtra;
}

/** JSON spelling of the AP2 structs (bigints as decimal strings). */
export interface CheckoutJson {
  merchantId: string;
  orderRef: Hex;
  lines: { sku: Hex; qty: number; unitPrice: string }[];
  total: string;
  deliverBy: number;
  expiresAt: number;
}

export interface PaymentMandateJson {
  mandateId: Hex;
  checkoutHash: Hex;
  payeeId: string;
  amount: string;
  issuedAt: number;
}

export interface PaymentRequired {
  x402Version: typeof X402_VERSION;
  error?: string;
  resource: { url: string; description?: string; mimeType?: string };
  accepts: PaymentRequirements[];
  extensions?: { ap2?: { vct: 'mandate.checkout.1'; checkout: CheckoutJson; merchantSignature: Hex } };
}

export interface PaymentPayload {
  x402Version: typeof X402_VERSION;
  resource?: { url: string; method?: string };
  accepted: PaymentRequirements;
  payload: {
    authorization: { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex };
    signature: Hex;
    salt: Hex;
    saltNonce: Hex;
  };
  extensions: {
    ap2: {
      vct: 'mandate.payment.1';
      paymentMandate: PaymentMandateJson;
      agentSignature: Hex;
      checkout: CheckoutJson;
      merchantSignature: Hex;
    };
  };
}

export interface SettleResponse {
  success: boolean;
  network: string;
  transaction?: Hex;
  payer?: Address;
  errorReason?: string;
  extensions?: { checkweigh?: { paymentInfoHash: Hex; paymentMandateHash: Hex; status: string } };
}

// ── (de)serialisation ───────────────────────────────────────────────────

export const checkoutToJson = (c: Checkout): CheckoutJson => ({
  merchantId: c.merchantId.toString(),
  orderRef: c.orderRef,
  lines: c.lines.map((l) => ({ sku: l.sku, qty: l.qty, unitPrice: l.unitPrice.toString() })),
  total: c.total.toString(),
  deliverBy: c.deliverBy,
  expiresAt: c.expiresAt,
});

export const checkoutFromJson = (c: CheckoutJson): Checkout => ({
  merchantId: BigInt(c.merchantId),
  orderRef: c.orderRef,
  lines: c.lines.map((l) => ({ sku: l.sku, qty: l.qty, unitPrice: BigInt(l.unitPrice) })),
  total: BigInt(c.total),
  deliverBy: c.deliverBy,
  expiresAt: c.expiresAt,
});

export const paymentMandateToJson = (p: PaymentMandate): PaymentMandateJson => ({
  ...p,
  payeeId: p.payeeId.toString(),
  amount: p.amount.toString(),
});

export const paymentMandateFromJson = (p: PaymentMandateJson): PaymentMandate => ({
  ...p,
  payeeId: BigInt(p.payeeId),
  amount: BigInt(p.amount),
});

const b64encode = (s: string) =>
  typeof Buffer !== 'undefined' ? Buffer.from(s, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(s)));
const b64decode = (s: string) =>
  typeof Buffer !== 'undefined' ? Buffer.from(s, 'base64').toString('utf8') : decodeURIComponent(escape(atob(s)));

/** x402 headers carry base64-encoded JSON. */
export const encodeHeader = (value: unknown): string =>
  b64encode(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
export const decodeHeader = <T>(header: string): T => JSON.parse(b64decode(header)) as T;

// ── requirements & reconstruction ───────────────────────────────────────

export function buildRequirements(args: {
  deployment: Pick<
    Deployment,
    'authCaptureEscrow' | 'checkweighOperator' | 'checkweighPolicy' | 'feeReceiver'
  >;
  merchantWallet: Address;
  amount: bigint;
  captureDeadline: number;
  refundDeadline: number;
  maxTimeoutSeconds?: number;
}): PaymentRequirements {
  return {
    scheme: 'auth-capture',
    network: AEVUM.network,
    amount: args.amount.toString(),
    asset: AEVUM.tUSD8,
    payTo: args.merchantWallet,
    maxTimeoutSeconds: args.maxTimeoutSeconds ?? 600,
    extra: {
      ...AEVUM.tUSD8Domain,
      authCaptureEscrow: args.deployment.authCaptureEscrow,
      captureAuthorizer: args.deployment.checkweighOperator,
      operatorType: 'policy',
      receiverAuthorizer: args.merchantWallet,
      policy: args.deployment.checkweighPolicy,
      paymentFlow: 'escrow',
      captureMode: 'deferred',
      captureDeadline: args.captureDeadline,
      refundDeadline: args.refundDeadline,
      minFeeBps: FEE_BPS,
      maxFeeBps: FEE_BPS,
      feeRecipient: args.deployment.feeReceiver,
      assetTransferMethod: 'eip3009',
    },
  };
}

/** Facilitator side: rebuild the on-chain PaymentInfo from requirements + payload (x402 PaymentInfo appendix). */
export function paymentInfoFromPayload(req: PaymentRequirements, p: PaymentPayload['payload']): PaymentInfo {
  return {
    operator: req.extra.captureAuthorizer,
    payer: p.authorization.from,
    receiver: req.payTo,
    token: req.asset,
    maxAmount: BigInt(req.amount),
    preApprovalExpiry: Number(p.authorization.validBefore),
    authorizationExpiry: req.extra.captureDeadline,
    refundExpiry: req.extra.refundDeadline,
    minFeeBps: req.extra.minFeeBps,
    maxFeeBps: req.extra.maxFeeBps,
    feeReceiver: req.extra.feeRecipient,
    salt: BigInt(p.salt),
  };
}

/** The payload's salt must reopen to (receiverAuthorizer, policy, saltNonce). */
export function checkSaltBinding(req: PaymentRequirements, p: PaymentPayload['payload']): boolean {
  return toBytes32Hex(bindSalt(req.extra.receiverAuthorizer, req.extra.policy, BigInt(p.saltNonce))) === p.salt.toLowerCase();
}
