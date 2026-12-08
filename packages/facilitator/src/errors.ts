import { decodeErrorResult, hexToBytes, isHex, type Abi, type Hex } from 'viem';
import {
  authCaptureEscrowAbi,
  checkweighOperatorAbi,
  checkweighPolicyAbi,
  goodsReceiptAbi,
  hexLabel,
  mandateRegistryAbi,
} from '@checkweigh/sdk';

/**
 * Turns a reverted simulation into a stable x402 reason string.
 *
 * - Errors the x402 auth-capture EVM binding names (escrow errors, the policy operator's typed errors, the
 *   FiatToken failures behind a token authorization) map to its `invalid_auth_capture_evm_*` codes.
 * - Checkweigh's own errors (mandate registry, receipts, out-of-band settlement) become
 *   `checkweigh_<error_snake_case>`, with the offending detail after a colon:
 *   `checkweigh_line_not_allowed:beans-decaf-1kg`, `checkweigh_payee_not_allowed:1860`.
 * - Anything else is `invalid_auth_capture_evm_simulation_failed`; nothing is ever read as success.
 */

export const SIMULATION_FAILED = 'invalid_auth_capture_evm_simulation_failed';

const SPEC: Record<string, string> = {
  // CheckweighOperator (x402 "policy" operator typed errors)
  WrongOperator: 'invalid_auth_capture_evm_operator_mismatch',
  SaltMismatch: 'invalid_auth_capture_evm_salt_binding_mismatch',
  ZeroAuthorizer: 'invalid_auth_capture_evm_missing_receiver_authorizer',
  InvalidSignature: 'invalid_auth_capture_evm_authorizer_signature',
  UnexpectedPaymentState: 'invalid_auth_capture_evm_unexpected_payment_state',
  InvalidPolicy: 'invalid_auth_capture_evm_policy',
  NonZeroPolicy: 'invalid_auth_capture_evm_policy',
  AuthorizationDenied: 'invalid_auth_capture_evm_policy_denied',
  // AuthCaptureEscrow
  AfterPreApprovalExpiry: 'invalid_auth_capture_evm_authorization_expired',
  InvalidExpiries: 'invalid_auth_capture_evm_deadline_ordering',
  ExceedsMaxAmount: 'invalid_auth_capture_evm_amount_mismatch',
  PaymentAlreadyCollected: 'invalid_auth_capture_evm_payment_already_collected',
  TokenCollectionFailed: 'invalid_auth_capture_evm_token_collection_failed',
  InvalidCollectorForOperation: 'invalid_auth_capture_evm_collector',
  InvalidSender: 'invalid_auth_capture_evm_operator_mismatch',
  ZeroAmount: 'invalid_auth_capture_evm_amount_mismatch',
  AmountOverflow: 'invalid_auth_capture_evm_amount_overflow',
  FeeBpsOverflow: 'invalid_auth_capture_evm_fee_bps',
  InvalidFeeBpsRange: 'invalid_auth_capture_evm_fee_bps_range',
  FeeBpsOutOfRange: 'invalid_auth_capture_evm_fee_bps_out_of_range',
  FeeAmountOutOfRange: 'invalid_auth_capture_evm_fee_bps_out_of_range',
  ZeroFeeReceiver: 'invalid_auth_capture_evm_zero_fee_receiver',
  InvalidFeeReceiver: 'invalid_auth_capture_evm_fee_receiver',
  AfterAuthorizationExpiry: 'invalid_auth_capture_evm_capture_deadline_expired',
  InsufficientAuthorization: 'invalid_auth_capture_evm_insufficient_authorization',
  ZeroAuthorization: 'invalid_auth_capture_evm_zero_authorization',
  AfterRefundExpiry: 'invalid_auth_capture_evm_refund_deadline_expired',
  RefundExceedsCapture: 'invalid_auth_capture_evm_refund_exceeds_capture',
};

/** FiatToken (tUSD8) reason strings raised from inside receiveWithAuthorization. */
const TOKEN_STRINGS: [RegExp, string][] = [
  [/invalid signature/i, 'invalid_auth_capture_evm_signature'],
  [/authorization is used or canceled/i, 'invalid_auth_capture_evm_payment_already_collected'],
  [/authorization is expired/i, 'invalid_auth_capture_evm_authorization_expired'],
  [/authorization is not yet valid/i, 'invalid_auth_capture_evm_authorization_not_yet_valid'],
  [/caller must be the payee/i, 'invalid_auth_capture_evm_token_collector_mismatch'],
  [/transfer amount exceeds balance/i, 'invalid_auth_capture_evm_insufficient_balance'],
  [/blacklisted/i, 'checkweigh_account_blacklisted'],
  [/paused/i, 'checkweigh_token_paused'],
];

const PAYMENT_INFO_FIELDS = [
  'operator',
  'payer',
  'receiver',
  'token',
  'maxAmount',
  'preApprovalExpiry',
  'authorizationExpiry',
  'feeBps',
  'feeReceiver',
  'salt',
  'refundExpiry',
];

type AbiError = Extract<Abi[number], { type: 'error' }>;

const errorsOf = (abi: Abi) => abi.filter((x): x is AbiError => x.type === 'error');

/** Every custom error a Checkweigh call can bubble up, deduplicated by signature. */
export const checkweighErrorsAbi: AbiError[] = (() => {
  const seen = new Set<string>();
  const out: AbiError[] = [];
  for (const abi of [
    mandateRegistryAbi,
    checkweighOperatorAbi,
    checkweighPolicyAbi,
    goodsReceiptAbi,
    authCaptureEscrowAbi,
  ] as unknown as Abi[]) {
    for (const e of errorsOf(abi)) {
      const sig = `${e.name}(${e.inputs.map((i) => i.type).join(',')})`;
      if (!seen.has(sig)) {
        seen.add(sig);
        out.push(e);
      }
    }
  }
  return out;
})();

export const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** bytes32 → its ASCII label when it is one (SKUs, order refs), else the hex. */
function bytes32Detail(value: Hex): string {
  const bytes = hexToBytes(value);
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  const printable = end > 0 && bytes.slice(0, end).every((b) => b >= 0x20 && b < 0x7f);
  return printable ? hexLabel(value) : value;
}

function detail(errorName: string, args: readonly unknown[]): string {
  if (errorName === 'PaymentInfoMismatch') return PAYMENT_INFO_FIELDS[Number(args[0])] ?? String(args[0]);
  return args
    .map((a) => {
      if (typeof a === 'string' && isHex(a) && a.length === 66) return bytes32Detail(a);
      if (typeof a === 'bigint' || typeof a === 'number' || typeof a === 'boolean') return String(a);
      return String(a);
    })
    .join(',');
}

/** The reason for a revert payload (raw `data` of a failed call). */
export function reasonFromRevert(data: Hex | undefined): string {
  if (!data || data === '0x') return SIMULATION_FAILED;
  let decoded: { errorName: string; args?: readonly unknown[] };
  try {
    decoded = decodeErrorResult({ abi: checkweighErrorsAbi, data });
  } catch {
    return SIMULATION_FAILED;
  }
  const { errorName } = decoded;
  const args = decoded.args ?? [];
  if (errorName === 'Error') {
    const message = String(args[0] ?? '');
    for (const [re, code] of TOKEN_STRINGS) if (re.test(message)) return code;
    return SIMULATION_FAILED;
  }
  if (errorName === 'Panic') return SIMULATION_FAILED;
  if (SPEC[errorName]) return SPEC[errorName];
  const d = args.length ? detail(errorName, args) : '';
  return `checkweigh_${snake(errorName)}${d ? `:${d}` : ''}`;
}

/** Digs the revert data out of a viem / JSON-RPC error. */
export function revertDataOf(err: unknown): Hex | undefined {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const o = cur as { data?: unknown; cause?: unknown; error?: unknown };
    if (typeof o.data === 'string' && isHex(o.data)) return o.data as Hex;
    if (o.data && typeof o.data === 'object' && typeof (o.data as { data?: unknown }).data === 'string') {
      const inner = (o.data as { data: string }).data;
      if (isHex(inner)) return inner as Hex;
    }
    cur = o.cause ?? o.error;
  }
  return undefined;
}

/** Reason for a thrown simulation error: decoded revert if there is one, else the generic failure. */
export const reasonFromError = (err: unknown): string => reasonFromRevert(revertDataOf(err));
