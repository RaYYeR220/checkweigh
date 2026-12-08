import { price, tusd } from './format';
import type { MandateView } from './types';

/**
 * The owner's sentence as tokens, and a cart checked against it in the order the registry checks it: supplier,
 * then each line's item, quantity and unit price, then the per-order limit, the period's budget and order count.
 * The page uses this to show which words a cart passes; the verdict that counts is the chain's.
 */

export type TokenKey = string;
export const tok = {
  sup: (agentId: string) => `sup:${agentId}`,
  item: (sku: string) => `item:${sku}`,
  qty: (sku: string) => `qty:${sku}`,
  price: (sku: string) => `price:${sku}`,
  order: 'order',
  budget: 'budget',
  count: 'count',
  exp: 'exp',
};

export interface Rules {
  suppliers: Record<string, boolean>;
  items: Record<string, boolean>;
  qty: Record<string, number>;
  price: Record<string, bigint>;
  perOrder: bigint;
  budget: bigint;
  maxOrders: number;
  /** payee names, to find the supplier a lookalike imitates */
  names: Record<string, string>;
}

/** The listed supplier whose name a stranger imitates ("Harbor Roast" → Harbour Roast), else the first one. */
export function imitated(name: string, names: Record<string, string>): string | undefined {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '').slice(0, 4);
  const ids = Object.keys(names);
  return ids.find((id) => key(names[id]) === key(name)) ?? ids[0];
}

export const rulesFrom = (m: MandateView): Rules => ({
  suppliers: Object.fromEntries(m.payees.map((p) => [p.agentId, true])),
  items: Object.fromEntries(m.lines.map((l) => [l.sku, true])),
  qty: Object.fromEntries(m.lines.map((l) => [l.sku, l.maxQty])),
  price: Object.fromEntries(m.lines.map((l) => [l.sku, BigInt(l.maxUnitPrice)])),
  perOrder: BigInt(m.maxPerOrder),
  budget: BigInt(m.budget),
  maxOrders: m.maxOrders,
  names: Object.fromEntries(m.payees.map((p) => [p.agentId, p.name])),
});

export interface CheckCart {
  agentId: string;
  supplierName?: string;
  lines: { sku: string; item?: string; unitMany?: string; qty: number; unitPrice: string }[];
  total: string;
}

export interface Verdict {
  lit: TokenKey[];
  bad?: TokenKey;
  /** short label for the struck token */
  short?: string;
  why?: string;
  ok: boolean;
  total: bigint;
}

export function checkCart(c: CheckCart, r: Rules, used: { spent: bigint; orders: number } = { spent: 0n, orders: 0 }, words?: Record<string, { item: string; unitMany: string }>): Verdict {
  const lit: TokenKey[] = [];
  const total = BigInt(c.total);
  const name = c.supplierName ?? `identity #${c.agentId}`;
  const no = (bad: TokenKey, short: string, why: string): Verdict => ({ lit, bad, short, why, ok: false, total });
  if (!r.suppliers[c.agentId]) {
    const like = imitated(name, r.names);
    const real = like ? r.names[like] : undefined;
    return no(
      like ? tok.sup(like) : tok.order,
      real && real !== name && r.suppliers[like!] !== false ? 'lookalike supplier' : 'supplier not on the mandate',
      real && real !== name ? `“${name}” is not ${real}: a different identity, not on the mandate.` : `${name} is not on the mandate.`,
    );
  }
  lit.push(tok.sup(c.agentId));
  for (const l of c.lines) {
    const item = words?.[l.sku]?.item ?? l.item ?? l.sku;
    const units = words?.[l.sku]?.unitMany ?? l.unitMany ?? 'units';
    if (!(l.sku in r.items)) {
      // an item the owner never listed: strike the item word of the line it replaces
      const swapped = Object.keys(r.items).find((k) => k.split('-')[0] === l.sku.split('-')[0]) ?? Object.keys(r.items)[0];
      return no(tok.item(swapped), `${item} substituted`, `The signed cart has ${item}, which the owner never listed.`);
    }
    if (!r.items[l.sku]) return no(tok.item(l.sku), 'item not on the mandate', `${item} is not on the mandate.`);
    lit.push(tok.item(l.sku));
    if (l.qty > r.qty[l.sku]) return no(tok.qty(l.sku), 'quantity over the mandate', `${l.qty} ${units} is more than ${r.qty[l.sku]}.`);
    lit.push(tok.qty(l.sku));
    if (BigInt(l.unitPrice) > r.price[l.sku]) {
      return no(tok.price(l.sku), 'price over the ceiling', `${price(l.unitPrice, 3)} a unit is over ${price(r.price[l.sku], 3)}.`);
    }
    lit.push(tok.price(l.sku));
  }
  if (total > r.perOrder) return no(tok.order, 'order over the limit', `${tusd(total)} is over ${tusd(r.perOrder)} an order.`);
  lit.push(tok.order);
  if (used.spent + total > r.budget) {
    return no(tok.budget, 'over the budget', `${tusd(used.spent)} already held or paid; ${tusd(total)} more passes ${tusd(r.budget)}.`);
  }
  lit.push(tok.budget);
  if (used.orders + 1 > r.maxOrders) return no(tok.count, 'too many orders', `Order ${used.orders + 1}; the mandate allows ${r.maxOrders}.`);
  lit.push(tok.count, tok.exp);
  return { lit, ok: true, total };
}

/** Token struck by a refusal code from the chain, if the code names one. */
export function tokenForReason(code: string | undefined, m: MandateView, cart?: CheckCart): TokenKey | undefined {
  if (!code) return undefined;
  const [name, detail] = code.split(':');
  const firstLine = cart?.lines[0]?.sku;
  const known = (sku?: string) => (sku && m.lines.some((l) => l.sku === sku) ? sku : undefined);
  switch (name) {
    case 'checkweigh_payee_not_allowed':
    case 'checkweigh_payment_info_mismatch': {
      if (cart && m.payees.some((p) => p.agentId === cart.agentId)) return tok.sup(cart.agentId);
      const names = Object.fromEntries(m.payees.map((p) => [p.agentId, p.name]));
      return tok.sup(imitated(cart?.supplierName ?? '', names) ?? '');
    }
    case 'checkweigh_line_not_allowed': {
      const swapped = m.lines.find((l) => l.sku.split('-')[0] === (detail ?? '').split('-')[0]);
      return tok.item(swapped?.sku ?? m.lines[0].sku);
    }
    case 'checkweigh_qty_exceeded':
      return tok.qty(known(detail) ?? known(firstLine) ?? m.lines[0].sku);
    case 'checkweigh_unit_price_exceeded':
      return tok.price(known(detail) ?? known(firstLine) ?? m.lines[0].sku);
    case 'checkweigh_over_per_order':
      return tok.order;
    case 'invalid_auth_capture_evm_policy_denied':
      return tok.budget;
    case 'checkweigh_checkout_expired':
    case 'checkweigh_mandate_inactive':
    case 'invalid_auth_capture_evm_authorization_expired':
      return tok.exp;
    default:
      return undefined;
  }
}
