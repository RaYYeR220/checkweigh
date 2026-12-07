import { isAddress, isHex, size, type Address, type Hex } from 'viem';
import {
  toBytes32Hex,
  type PaymentInfo,
  type PaymentPayload,
  type PaymentRequirements,
  type SettleResponse,
} from '@checkweigh/sdk';

/**
 * Wire shapes the facilitator speaks beyond what the SDK already types: the x402 auth-capture lifecycle
 * payloads (`payload.type` = capture | void | refund), the verify response, and JSON spellings of PaymentInfo.
 */

/** PaymentInfo on the wire: amounts as decimal strings, salt as a 0x-prefixed 32-byte hex string. */
export interface PaymentInfoJson {
  operator: Address;
  payer: Address;
  receiver: Address;
  token: Address;
  maxAmount: string;
  preApprovalExpiry: number;
  authorizationExpiry: number;
  refundExpiry: number;
  minFeeBps: number;
  maxFeeBps: number;
  feeReceiver: Address;
  salt: Hex;
}

export interface CapturePayload {
  type: 'capture';
  paymentInfo: PaymentInfoJson;
  saltNonce: Hex;
  amount: string;
  feeAmount: string;
  feeReceiver: Address;
  expectedCapturableAmount: string;
  expectedRefundableAmount: string;
  authorizerSignature: Hex;
  voidAuthorizerSignature?: Hex;
}

export interface VoidPayload {
  type: 'void';
  paymentInfo: PaymentInfoJson;
  saltNonce: Hex;
  authorizerSignature: Hex;
}

export interface RefundPayload {
  type: 'refund';
  paymentInfo: PaymentInfoJson;
  saltNonce: Hex;
  amount: string;
  expectedCapturableAmount: string;
  expectedRefundableAmount: string;
  authorizerSignature: Hex;
}

export type LifecyclePayload = CapturePayload | VoidPayload | RefundPayload;

export interface LifecyclePaymentPayload {
  x402Version: 2;
  accepted: PaymentRequirements;
  payload: LifecyclePayload;
}

/** Body of POST /verify and POST /settle. */
export interface FacilitatorRequest {
  x402Version: 2;
  paymentPayload: PaymentPayload | LifecyclePaymentPayload;
  paymentRequirements: PaymentRequirements;
}

export interface VerifyResponse {
  isValid: boolean;
  invalidReason?: string;
  payer?: Address;
  extensions?: SettleResponse['extensions'];
}

export const isLifecyclePayload = (p: FacilitatorRequest['paymentPayload']): p is LifecyclePaymentPayload =>
  typeof (p?.payload as { type?: unknown } | undefined)?.type === 'string';

export const paymentInfoToJson = (pi: PaymentInfo): PaymentInfoJson => ({
  operator: pi.operator,
  payer: pi.payer,
  receiver: pi.receiver,
  token: pi.token,
  maxAmount: pi.maxAmount.toString(),
  preApprovalExpiry: pi.preApprovalExpiry,
  authorizationExpiry: pi.authorizationExpiry,
  refundExpiry: pi.refundExpiry,
  minFeeBps: pi.minFeeBps,
  maxFeeBps: pi.maxFeeBps,
  feeReceiver: pi.feeReceiver,
  salt: toBytes32Hex(pi.salt),
});

const uint = (v: unknown, field: string): bigint => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(v)) return BigInt(v);
  throw new Error(`${field} must be an unsigned integer`);
};

const int = (v: unknown, field: string): number => {
  const n = uint(v, field);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${field} is out of range`);
  return Number(n);
};

const address = (v: unknown, field: string): Address => {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new Error(`${field} must be an address`);
  return v as Address;
};

/** Parses a PaymentInfo from JSON (bigints as decimal or hex strings). Throws on anything malformed. */
export function paymentInfoFromJson(j: unknown): PaymentInfo {
  if (!j || typeof j !== 'object') throw new Error('paymentInfo must be an object');
  const o = j as Record<string, unknown>;
  return {
    operator: address(o.operator, 'operator'),
    payer: address(o.payer, 'payer'),
    receiver: address(o.receiver, 'receiver'),
    token: address(o.token, 'token'),
    maxAmount: uint(o.maxAmount, 'maxAmount'),
    preApprovalExpiry: int(o.preApprovalExpiry, 'preApprovalExpiry'),
    authorizationExpiry: int(o.authorizationExpiry, 'authorizationExpiry'),
    refundExpiry: int(o.refundExpiry, 'refundExpiry'),
    minFeeBps: int(o.minFeeBps, 'minFeeBps'),
    maxFeeBps: int(o.maxFeeBps, 'maxFeeBps'),
    feeReceiver: address(o.feeReceiver, 'feeReceiver'),
    salt: uint(o.salt, 'salt'),
  };
}

export const parseUint = uint;
export const parseAddress = address;

export const isBytes32 = (v: unknown): v is Hex =>
  typeof v === 'string' && isHex(v, { strict: true }) && size(v) === 32;
export const isSignature = (v: unknown): v is Hex => typeof v === 'string' && isHex(v, { strict: true }) && size(v) > 0;

/** JSON.stringify replacer for bigints. */
export const jsonSafe = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v))) as T;

/** A facilitator app in the same process (anything with Hono's `request`), with the same calls as over HTTP. */
export function localFacilitator(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }) {
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
    });
    return (await res.json()) as T;
  };
  return {
    verify: (body: FacilitatorRequest) => post<VerifyResponse>('/verify', body),
    settle: (body: FacilitatorRequest) => post<SettleResponse>('/settle', body),
  };
}

/** Facilitator over HTTP, for resource servers that do not run it in-process. */
export function httpFacilitator(baseUrl: string, init: { headers?: Record<string, string> } = {}) {
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await fetch(new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...init.headers },
      body: JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
    });
    const text = await res.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`facilitator ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    }
  };
  return {
    verify: (body: FacilitatorRequest) => post<VerifyResponse>('verify', body),
    settle: (body: FacilitatorRequest) => post<SettleResponse>('settle', body),
    supported: async () => (await fetch(new URL('supported', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`))).json(),
  };
}
