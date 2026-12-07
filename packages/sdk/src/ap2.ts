import type { Address, Hex } from 'viem';
import { formatTusd8 } from './chain.js';
import { mandateId } from './hash.js';
import type { Checkout, OpenMandate, PaymentMandate } from './types.js';

/**
 * AP2 v0.2 views of Checkweigh's on-chain structs. Field names and `vct` values follow the AP2 SDK models
 * (google-agentic-commerce/AP2, code/sdk/python/ap2/sdk/generated). Checkweigh proves them with EIP-712
 * signatures checked on-chain instead of SD-JWT, so a contract can enforce them.
 */
export interface Ap2Merchant {
  id: string; // ERC-8004 agentId on QDay AgentIdentity
  name?: string;
}

export function openCheckoutMandate(m: OpenMandate, merchants: Record<string, string> = {}) {
  return {
    vct: 'mandate.checkout.open.1' as const,
    constraints: [
      {
        type: 'checkout.allowed_merchants' as const,
        allowed: m.payees.map((id) => ({ id: id.toString(), name: merchants[id.toString()] })),
      },
      {
        type: 'checkout.line_items' as const,
        items: m.lines.map((r) => ({
          id: r.sku,
          acceptable_items: [{ id: r.sku, title: hexLabel(r.sku) }],
          quantity: r.maxQty,
          max_unit_price: formatTusd8(r.maxUnitPrice, 6),
        })),
      },
    ],
    cnf: { address: m.agent },
    iat: m.notBefore,
    exp: m.expiresAt,
  };
}

export function openPaymentMandate(m: OpenMandate) {
  const checkoutDigest = mandateId(m);
  return {
    vct: 'mandate.payment.open.1' as const,
    constraints: [
      { type: 'payment.allowed_payees' as const, allowed: m.payees.map((id) => ({ id: id.toString() })) },
      { type: 'payment.amount_range' as const, currency: 'USD', max: Number(m.maxPerOrder / 10_000n) },
      { type: 'payment.reference' as const, conditional_transaction_id: checkoutDigest },
      {
        type: 'payment.agent_recurrence' as const,
        frequency: frequencyName(m.period),
        max_occurrences: m.maxOrdersPerPeriod,
      },
      { type: 'payment.budget' as const, max: Number(formatTusd8(m.budget, 2)) },
    ],
    payment_instrument: { type: 'erc20.tUSD8', account: m.account as Address },
    cnf: { address: m.agent },
    iat: m.notBefore,
    exp: m.expiresAt,
  };
}

export function closedPaymentMandate(p: PaymentMandate, c: Checkout, payer: Address) {
  return {
    vct: 'mandate.payment.1' as const,
    transaction_id: p.checkoutHash,
    payee: { id: p.payeeId.toString() },
    payment_amount: { currency: 'USD', amount: Number(p.amount / 10_000n) },
    payment_instrument: { type: 'erc20.tUSD8', account: payer },
    iat: p.issuedAt,
    exp: c.expiresAt,
    mandate_id: p.mandateId,
  };
}

function frequencyName(seconds: number): string {
  if (seconds === 86_400) return 'DAILY';
  if (seconds === 604_800) return 'WEEKLY';
  if (seconds === 1_209_600) return 'BIWEEKLY';
  return 'ON_DEMAND';
}

/** bytes32 ASCII label back to text (SKUs, order refs). */
export function hexLabel(value: Hex): string {
  const bytes = value.slice(2).match(/../g) ?? [];
  return bytes
    .map((b) => parseInt(b, 16))
    .filter((c) => c !== 0)
    .map((c) => String.fromCharCode(c))
    .join('');
}
