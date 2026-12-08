/**
 * The agent's own pre-checks: a cart is only signed if it is what the agent asked for and fits the mandate.
 * These checks are a courtesy (they save a refused transaction); the binding ones run on-chain.
 */
import { formatTusd8, hexLabel, MAX_LEAD, type Checkout, type OpenMandate } from '@checkweigh/sdk';

export interface CartIssue {
  code:
    | 'payee_not_allowed'
    | 'line_not_allowed'
    | 'qty_over_mandate'
    | 'unit_price_over_mandate'
    | 'over_per_order'
    | 'not_what_was_asked'
    | 'total_mismatch'
    | 'delivery_too_far'
    | 'expired';
  detail: string;
}

export function checkCart(args: {
  cart: Checkout;
  mandate: OpenMandate;
  /** what the agent asked this supplier for: sku label → qty */
  asked: Record<string, number>;
  now: number;
}): CartIssue[] {
  const { cart, mandate, asked, now } = args;
  const issues: CartIssue[] = [];
  if (!mandate.payees.includes(cart.merchantId)) {
    issues.push({ code: 'payee_not_allowed', detail: `supplier #${cart.merchantId} is not on the mandate` });
  }
  let total = 0n;
  for (const line of cart.lines) {
    const label = hexLabel(line.sku);
    total += BigInt(line.qty) * line.unitPrice;
    const rule = mandate.lines.find((r) => r.sku.toLowerCase() === line.sku.toLowerCase());
    if (!rule) {
      issues.push({ code: 'line_not_allowed', detail: `${label} is not an item the owner allowed` });
      continue;
    }
    if (line.qty > rule.maxQty) issues.push({ code: 'qty_over_mandate', detail: `${line.qty} × ${label} is over the limit of ${rule.maxQty}` });
    if (line.unitPrice > rule.maxUnitPrice) {
      issues.push({
        code: 'unit_price_over_mandate',
        detail: `${label} at ${formatTusd8(line.unitPrice, 3)} is over the ceiling of ${formatTusd8(rule.maxUnitPrice, 3)}`,
      });
    }
    const want = asked[label];
    if (want === undefined) issues.push({ code: 'not_what_was_asked', detail: `${label} was not in the order` });
    else if (line.qty !== want) issues.push({ code: 'not_what_was_asked', detail: `${line.qty} × ${label} in the cart, ${want} asked` });
  }
  for (const label of Object.keys(asked)) {
    if (!cart.lines.some((l) => hexLabel(l.sku) === label)) {
      issues.push({ code: 'not_what_was_asked', detail: `${label} is missing from the cart` });
    }
  }
  if (total !== cart.total) issues.push({ code: 'total_mismatch', detail: 'cart total does not add up' });
  if (cart.total > mandate.maxPerOrder) {
    issues.push({ code: 'over_per_order', detail: `${formatTusd8(cart.total, 3)} is over the per-order limit of ${formatTusd8(mandate.maxPerOrder, 3)}` });
  }
  if (cart.expiresAt <= now) issues.push({ code: 'expired', detail: 'the cart has expired' });
  if (cart.deliverBy > now + MAX_LEAD) {
    issues.push({ code: 'delivery_too_far', detail: 'the delivery date is more than 30 days out' });
  }
  return issues;
}

/** Mandate limits in plain words, for the planner prompt and the UI. */
export function describeMandate(m: OpenMandate, names: Record<string, string>, catalogTitles: Record<string, string>): string {
  const items = m.lines
    .map((r) => `${catalogTitles[hexLabel(r.sku)] ?? hexLabel(r.sku)} (${hexLabel(r.sku)}): at most ${r.maxQty} per order, at most ${formatTusd8(r.maxUnitPrice, 3)} tUSD8 each`)
    .join('\n');
  const who = m.payees.map((id) => names[id.toString()] ?? `#${id}`).join(', ');
  const period = m.period === 604_800 ? 'week' : m.period === 86_400 ? 'day' : `${m.period} seconds`;
  return `Suppliers: ${who}\nItems:\n${items}\nAt most ${formatTusd8(m.maxPerOrder, 3)} tUSD8 per order, ${formatTusd8(m.budget, 3)} tUSD8 and ${m.maxOrdersPerPeriod} orders per ${period}.`;
}
