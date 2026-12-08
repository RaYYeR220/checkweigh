/**
 * Refusal codes from the facilitator and the contracts, in plain words. The codes follow the x402 auth-capture EVM
 * binding (`invalid_auth_capture_evm_*`) and Checkweigh's own errors (`checkweigh_<error>:<detail>`).
 */

export interface Explained {
  /** short label for a chip: "item not on the mandate" */
  label: string;
  /** one or two plain sentences */
  sentence: string;
  /** which token of the owner's sentence the refusal breaks */
  token?: { kind: 'sup' | 'item' | 'qty' | 'price' | 'order' | 'budget' | 'count' | 'exp'; sku?: string; agentId?: string };
  /** the contract that refused, when known */
  by?: string;
}

export interface ExplainContext {
  stage?: 'hold' | 'capture' | 'count-in' | 'close';
  items?: Record<string, string>;
  suppliers?: Record<string, string>;
}

const PAYMENT_INFO_FIELDS: Record<string, string> = {
  operator: 'the payment names a different operator contract',
  payer: 'the payment is drawn on an account that is not the café’s',
  receiver: 'the payment names a wallet that is not the supplier’s registered wallet',
  token: 'the payment is in a token other than tUSD8',
  maxAmount: 'the held amount differs from the cart total',
  preApprovalExpiry: 'the payment window does not match the cart',
  authorizationExpiry: 'the capture deadline is not the one the mandate and the delivery date fix',
  feeBps: 'the fee is not the registry’s fixed 0.5%',
  feeReceiver: 'the fee goes to an unknown address',
  salt: 'the payment is not bound to this mandate',
  refundExpiry: 'the refund deadline is not the one the registry fixes',
};

export function explainReason(code: string | undefined, ctx: ExplainContext = {}): Explained {
  const e = explain(code, ctx);
  return { ...e, sentence: capitalise(e.sentence) };
}

function explain(code: string | undefined, ctx: ExplainContext): Explained {
  if (!code) return { label: 'refused', sentence: 'Refused.' };
  const [name, detail = ''] = code.split(':');
  const item = (sku: string) => ctx.items?.[sku] ?? sku;
  const who = (id: string) => ctx.suppliers?.[id] ?? `identity #${id}`;
  switch (name) {
    case 'checkweigh_payee_not_allowed':
      return {
        label: 'supplier not on the mandate',
        sentence: `${who(detail)} (ERC-8004 #${detail}) is not one of the café’s suppliers. A lookalike name is a different identity, so the registry refused the cart and nothing was held.`,
        token: { kind: 'sup', agentId: detail },
        by: 'MandateRegistry',
      };
    case 'checkweigh_line_not_allowed':
      return {
        label: 'item not on the mandate',
        sentence: `${item(detail)} is not on the owner’s list. The registry refused the signed cart and nothing was held.`,
        token: { kind: 'item', sku: detail },
        by: 'MandateRegistry',
      };
    case 'checkweigh_qty_exceeded':
      return {
        label: 'quantity over the mandate',
        sentence: `More ${item(detail)} than the owner allows in one order. Refused; nothing was held.`,
        token: { kind: 'qty', sku: detail },
        by: 'MandateRegistry',
      };
    case 'checkweigh_unit_price_exceeded':
      return {
        label: 'price over the ceiling',
        sentence: `The unit price for ${item(detail)} is above the owner’s ceiling. Refused; nothing was held.`,
        token: { kind: 'price', sku: detail },
        by: 'MandateRegistry',
      };
    case 'checkweigh_over_per_order':
      return {
        label: 'order over the limit',
        sentence: 'The cart total is above the per-order limit. Refused; nothing was held.',
        token: { kind: 'order' },
        by: 'MandateRegistry',
      };
    case 'checkweigh_checkout_already_paid':
      return {
        label: 'cart already paid',
        sentence: 'The café already paid this exact signed cart. A merchant-signed cart can be paid once per account, whatever signature comes with it.',
        by: 'MandateRegistry',
      };
    case 'checkweigh_delivery_too_far':
      return {
        label: 'delivery date too far out',
        sentence: 'The cart sets its delivery date more than 30 days ahead, which would tie up the hold. Refused; nothing was held.',
        token: { kind: 'exp' },
        by: 'MandateRegistry',
      };
    case 'checkweigh_receipt_window_closed':
      return {
        label: 'count-in window closed',
        sentence: 'The acceptance window has closed, so the delivery stands as received. A late count-in cannot undo it.',
        by: 'GoodsReceipt',
      };
    case 'checkweigh_agent_revoked':
      return {
        label: 'agent revoked',
        sentence: 'The owner revoked this mandate, so the agent’s key can no longer count deliveries in.',
        by: 'GoodsReceipt',
      };
    case 'checkweigh_already_presented':
      return { label: 'payment already presented', sentence: 'This closed mandate was already used for a payment.', by: 'MandateRegistry' };
    case 'checkweigh_checkout_expired':
      return {
        label: 'cart expired',
        sentence: 'The cart’s quote window or delivery date has passed. Refused; nothing was held.',
        token: { kind: 'exp' },
        by: 'MandateRegistry',
      };
    case 'checkweigh_payment_info_mismatch':
      return {
        label: detail === 'receiver' ? 'payout wallet changed' : 'payment terms changed',
        sentence: `${capitalise(PAYMENT_INFO_FIELDS[detail] ?? 'the payment terms do not match the cart')}. The registry pays a supplier only at the wallet of its ERC-8004 identity, so nothing was held.`,
        token: detail === 'receiver' ? { kind: 'sup' } : undefined,
        by: 'MandateRegistry',
      };
    case 'checkweigh_mandate_inactive':
      return { label: 'mandate inactive', sentence: 'The owner’s mandate is revoked or expired, so the agent can spend nothing.', token: { kind: 'exp' }, by: 'MandateRegistry' };
    case 'checkweigh_bad_agent_sig':
      return { label: 'not the café’s agent', sentence: 'The payment was not signed by the agent key the mandate names.', by: 'MandateRegistry' };
    case 'checkweigh_bad_merchant_sig':
      return { label: 'cart not signed by the supplier', sentence: 'The supplier’s identity wallet did not sign this cart.', by: 'MandateRegistry' };
    case 'checkweigh_unknown_merchant':
      return { label: 'unknown supplier', sentence: 'The supplier has no ERC-8004 identity wallet.', by: 'MandateRegistry' };
    case 'checkweigh_mandate_mismatch':
      return { label: 'payment does not match the cart', sentence: 'The agent’s closed mandate names a different cart, supplier or amount.', by: 'MandateRegistry' };
    case 'checkweigh_total_mismatch':
      return { label: 'total does not add up', sentence: 'The cart total is not the sum of its lines.', by: 'MandateRegistry' };
    case 'checkweigh_lines_not_sorted':
      return { label: 'malformed cart', sentence: 'The cart lines are malformed.', by: 'MandateRegistry' };
    case 'invalid_auth_capture_evm_policy_denied':
      return ctx.stage === 'capture'
        ? {
            label: 'more than was counted in',
            sentence: 'The supplier asked to capture more than the café counted in. The policy caps every capture at the counted-in value.',
            by: 'CheckweighOperator',
          }
        : {
            label: 'over the period’s limits',
            sentence: 'This hold would pass the mandate’s budget or order count for the period, so the policy refused it.',
            token: { kind: 'budget' },
            by: 'CheckweighOperator',
          };
    case 'invalid_auth_capture_evm_insufficient_authorization':
      return { label: 'more than is held', sentence: 'The capture asks for more than the hold still contains.', by: 'AuthCaptureEscrow' };
    case 'invalid_auth_capture_evm_payment_already_collected':
      return { label: 'already collected', sentence: 'This payment was already collected once; it cannot be collected again.', by: 'AuthCaptureEscrow' };
    case 'invalid_auth_capture_evm_insufficient_balance':
      return { label: 'café balance too low', sentence: 'The café’s account does not hold enough tUSD8 for this hold.', by: 'tUSD8' };
    case 'invalid_auth_capture_evm_authorization_expired':
      return { label: 'authorization expired', sentence: 'The payment authorization’s time window has passed.', token: { kind: 'exp' } };
    case 'invalid_auth_capture_evm_unexpected_payment_state':
      return { label: 'escrow changed', sentence: 'The escrow balance changed after the supplier signed; it has to sign again.', by: 'CheckweighOperator' };
    case 'invalid_auth_capture_evm_capture_deadline_expired':
      return { label: 'capture deadline passed', sentence: 'The capture deadline has passed; the hold can only go back to the café.' };
    case 'invalid_auth_capture_evm_authorizer_signature':
      return { label: 'not signed by the supplier', sentence: 'The supplier’s wallet did not sign this request.', by: 'CheckweighOperator' };
    case 'invalid_auth_capture_evm_salt_binding_mismatch':
      return { label: 'payment not bound', sentence: 'The payment is not bound to this supplier and policy.', by: 'CheckweighOperator' };
    case 'checkweigh_nothing_to_settle':
      return { label: 'nothing to settle', sentence: 'Nothing has been counted in yet, so there is nothing to pay.', by: 'CheckweighOperator' };
    case 'checkweigh_not_releasable':
      return { label: 'not releasable yet', sentence: 'The hold goes back only after a dispute and once the delivery date has passed.', by: 'CheckweighOperator' };
    case 'checkweigh_already_closed':
      return { label: 'already closed', sentence: 'This order is already settled.', by: 'CheckweighOperator' };
    case 'checkweigh_exceeds_ordered':
      return { label: 'more than ordered', sentence: 'A count-in cannot record more than was ordered.', by: 'GoodsReceipt' };
    case 'checkweigh_settlement_unconfirmed':
      return { label: 'waiting for a receipt', sentence: 'The transaction was sent but no receipt has arrived yet. It may still land.' };
    case 'checkweigh_relay_failed':
      return { label: 'relay failed', sentence: 'The facilitator could not send the transaction. Nothing changed.' };
    case 'invalid_auth_capture_evm_simulation_failed':
      return { label: 'refused', sentence: 'The contracts refused the call.' };
    default:
      return { label: 'refused', sentence: `Refused by the contracts (${code}).` };
  }
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
