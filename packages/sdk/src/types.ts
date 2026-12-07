import { stringToHex, type Address, type Hex } from 'viem';

/** checkout.line_items requirement with a unit-price ceiling. */
export interface LineRule {
  sku: Hex;
  maxQty: number;
  maxUnitPrice: bigint;
}

/** AP2 open checkout + open payment mandate, as the on-chain registry stores it. */
export interface OpenMandate {
  account: Address;
  agent: Address;
  payees: bigint[];
  lines: LineRule[];
  maxPerOrder: bigint;
  budget: bigint;
  period: number;
  maxOrdersPerPeriod: number;
  notBefore: number;
  expiresAt: number;
  acceptanceWindow: number;
  arbiterId: bigint;
  salt: Hex;
}

export interface Line {
  sku: Hex;
  qty: number;
  unitPrice: bigint;
}

/** The merchant-signed cart. Lines sorted by sku, strictly increasing. */
export interface Checkout {
  merchantId: bigint;
  orderRef: Hex;
  lines: Line[];
  total: bigint;
  deliverBy: number;
  expiresAt: number;
}

/** AP2 closed payment mandate, signed by the agent's session key. */
export interface PaymentMandate {
  mandateId: Hex;
  checkoutHash: Hex;
  payeeId: bigint;
  amount: bigint;
  issuedAt: number;
}

/** commerce-payments AuthCaptureEscrow.PaymentInfo */
export interface PaymentInfo {
  operator: Address;
  payer: Address;
  receiver: Address;
  token: Address;
  maxAmount: bigint;
  preApprovalExpiry: number;
  authorizationExpiry: number;
  refundExpiry: number;
  minFeeBps: number;
  maxFeeBps: number;
  feeReceiver: Address;
  salt: bigint;
}

/** bytes32 identifiers (SKUs, order refs) are left-aligned ASCII, like Solidity string literals. */
export function bytes32(text: string): Hex {
  if (new TextEncoder().encode(text).length > 32) throw new Error(`"${text}" is longer than 32 bytes`);
  return stringToHex(text, { size: 32 });
}

export function sortLines<T extends { sku: Hex }>(lines: T[]): T[] {
  return [...lines].sort((a, b) => (BigInt(a.sku) < BigInt(b.sku) ? -1 : BigInt(a.sku) > BigInt(b.sku) ? 1 : 0));
}

export function checkoutTotal(lines: Line[]): bigint {
  return lines.reduce((sum, l) => sum + BigInt(l.qty) * l.unitPrice, 0n);
}
