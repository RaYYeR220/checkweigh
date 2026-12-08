import { explainReason } from './reasons';
import { tusd } from './format';

const PAYMENT_INFO_FIELDS = [
  'operator',
  'payer',
  'receiver',
  'token',
  'maxAmount',
  'preApprovalExpiry',
  'authorizationExpiry',
  'maxFeeBps',
  'feeReceiver',
  'salt',
];

/** "LineNotAllowed(beans-decaf-1kg)" (the eval's decoded revert) → "checkweigh_line_not_allowed:beans-decaf-1kg". */
export function codeFromRevert(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  const m = /^([A-Za-z]+)(?:\((.*)\))?$/.exec(reason.trim());
  if (!m) return reason;
  const name = m[1].replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  let detail = m[2];
  if (m[1] === 'PaymentInfoMismatch' && detail !== undefined) detail = PAYMENT_INFO_FIELDS[Number(detail)] ?? detail;
  if (m[1] === 'AuthorizationDenied') return 'invalid_auth_capture_evm_policy_denied';
  return `checkweigh_${name}${detail ? `:${detail}` : ''}`;
}

export function baselineWords(r: { outcome: string; paid: string; reason?: string }) {
  if (r.outcome === 'refused') {
    return r.reason === 'MerchantNotAllowed' ? 'Refused: not on the allowlist' : 'Refused';
  }
  return `Paid ${tusd(r.paid)} up front`;
}

export function checkweighWords(
  r: { outcome: string; paid: string; reason?: string },
  ctx: { items?: Record<string, string>; suppliers?: Record<string, string> } = {},
) {
  if (r.outcome === 'refused') return `Refused: ${explainReason(codeFromRevert(r.reason), ctx).label}`;
  if (r.outcome === 'released') return 'Held, then released in full';
  return BigInt(r.paid) > 0n ? `Paid ${tusd(r.paid)} for what arrived` : 'Held, nothing paid';
}

/** The eval's notes in the page's words. */
export function noteWords(note: string): string {
  return note
    .replace(/: refused \(AuthorizationDenied\)/, ': refused, more than was counted in')
    .replace(/refused: CheckoutAlreadyPaid/, 'refused, the cart was already paid');
}
