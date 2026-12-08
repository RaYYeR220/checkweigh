import type { Address, Hex, PublicClient } from 'viem';
import {
  authCaptureEscrowAbi,
  checkweighOperatorAbi,
  goodsReceiptAbi,
  mandateRegistryAbi,
  type Deployment,
} from '@checkweigh/sdk';

/** Chain reads shared by every route. The chain is the only record Checkweigh keeps. */

export interface EscrowState {
  hasCollectedPayment: boolean;
  capturableAmount: bigint;
  refundableAmount: bigint;
}

export async function paymentState(client: PublicClient, d: Deployment, pih: Hex): Promise<EscrowState> {
  const [hasCollectedPayment, capturableAmount, refundableAmount] = await client.readContract({
    address: d.authCaptureEscrow,
    abi: authCaptureEscrowAbi,
    functionName: 'paymentState',
    args: [pih],
  });
  return { hasCollectedPayment, capturableAmount, refundableAmount };
}

export const closedOf = (client: PublicClient, d: Deployment, pih: Hex) =>
  client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'closedOf', args: [pih] });

export const linesOf = (client: PublicClient, d: Deployment, pih: Hex) =>
  client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'linesOf', args: [pih] });

export const mandateOf = (client: PublicClient, d: Deployment, mandateId: Hex) =>
  client.readContract({
    address: d.mandateRegistry,
    abi: mandateRegistryAbi,
    functionName: 'mandateOf',
    args: [mandateId],
  });

export const receiptOf = (client: PublicClient, d: Deployment, pih: Hex) =>
  client.readContract({ address: d.goodsReceipt, abi: goodsReceiptAbi, functionName: 'receiptOf', args: [pih] });

export const receivedOf = (client: PublicClient, d: Deployment, pih: Hex) =>
  client.readContract({ address: d.goodsReceipt, abi: goodsReceiptAbi, functionName: 'receivedOf', args: [pih] });

export const operatorClosed = (client: PublicClient, d: Deployment, pih: Hex) =>
  client.readContract({
    address: d.checkweighOperator,
    abi: checkweighOperatorAbi,
    functionName: 'closed',
    args: [pih],
  });

export const paymentOfMandate = (client: PublicClient, d: Deployment, pmHash: Hex) =>
  client.readContract({
    address: d.mandateRegistry,
    abi: mandateRegistryAbi,
    functionName: 'paymentOfMandate',
    args: [pmHash],
  });

/** A merchant-signed cart is payable once per paying account. */
export const paymentOfCheckout = (client: PublicClient, d: Deployment, payer: Address, checkoutHash: Hex) =>
  client.readContract({
    address: d.mandateRegistry,
    abi: mandateRegistryAbi,
    functionName: 'paymentOfCheckout',
    args: [payer, checkoutHash],
  });

/**
 * Where a hold stands, from chain state alone:
 *   presented  — the closed mandate is on chain but no funds were collected
 *   held       — the full order value sits in escrow, nothing counted in yet
 *   counted-in — a goods receipt exists, nothing paid out yet
 *   disputed   — the buyer disputed and nothing has been counted in
 *   part-paid  — some of the hold went to the supplier, the rest is still held
 *   settled    — the order is closed and the supplier was paid for what arrived
 *   released   — the order is closed with nothing paid; the whole hold went back to the buyer
 */
export type PaymentStatus =
  'unknown' | 'presented' | 'held' | 'counted-in' | 'disputed' | 'part-paid' | 'settled' | 'released';

export function deriveStatus(s: {
  presented: boolean;
  escrow: EscrowState;
  receipt: { exists: boolean; disputed: boolean };
  closed: boolean;
}): PaymentStatus {
  if (!s.escrow.hasCollectedPayment) return s.presented ? 'presented' : 'unknown';
  const { capturableAmount: held, refundableAmount: paid } = s.escrow;
  if (s.closed || held === 0n) return paid > 0n ? 'settled' : 'released';
  if (paid > 0n) return 'part-paid';
  if (s.receipt.exists) return 'counted-in';
  if (s.receipt.disputed) return 'disputed';
  return 'held';
}

/** Full chain-derived view of one payment, for GET /checkweigh/payment/:paymentInfoHash. */
export async function paymentView(client: PublicClient, d: Deployment, pih: Hex) {
  const [closed, lines, escrow, receipt, received, isClosed] = await Promise.all([
    closedOf(client, d, pih),
    linesOf(client, d, pih),
    paymentState(client, d, pih),
    receiptOf(client, d, pih),
    receivedOf(client, d, pih),
    operatorClosed(client, d, pih),
  ]);
  const mandate = closed.exists ? await mandateOf(client, d, closed.mandateId) : undefined;
  const status = deriveStatus({ presented: closed.exists, escrow, receipt, closed: isClosed });
  return {
    paymentInfoHash: pih,
    status,
    closedMandate: closed.exists
      ? {
          mandateId: closed.mandateId,
          paymentMandateHash: closed.paymentMandateHash,
          checkoutHash: closed.checkoutHash,
          merchantId: closed.merchantId,
          amount: closed.amount,
          deliverBy: closed.deliverBy,
          acceptanceEndsAt: closed.deliverBy + (mandate?.acceptanceWindow ?? 0),
          account: mandate?.account as Address | undefined,
          lines,
        }
      : null,
    escrow,
    receipt: receipt.exists || receipt.disputed ? { ...receipt, receivedQty: received } : null,
    closed: isClosed,
  };
}
