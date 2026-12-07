import type { Hex } from 'viem';

/**
 * Client-side payment identity. x402 rule: once a PAYMENT-SIGNATURE has been sent, a timeout means "unknown",
 * never "failed" — the client must not sign a second payment for the same order. The store maps an order key
 * (merchant + orderRef) to the one closed mandate signed for it; retries resend that same payment.
 */
export type PaymentRecordState = 'signed' | 'sent' | 'held' | 'settled' | 'refused' | 'unknown';

export interface PaymentRecord {
  orderKey: string;
  paymentMandateHash: Hex;
  paymentInfoHash: Hex;
  payloadHeader: string;
  state: PaymentRecordState;
  updatedAt: number;
}

export interface PaymentStore {
  get(orderKey: string): Promise<PaymentRecord | undefined>;
  put(record: PaymentRecord): Promise<void>;
}

export class MemoryPaymentStore implements PaymentStore {
  private readonly records = new Map<string, PaymentRecord>();
  async get(orderKey: string) {
    return this.records.get(orderKey);
  }
  async put(record: PaymentRecord) {
    this.records.set(record.orderKey, record);
  }
}

export const orderKey = (merchantId: bigint, orderRef: Hex) => `${merchantId}:${orderRef.toLowerCase()}`;
