/**
 * A supplier's statement, folded from on-chain logs: holds placed with the supplier, what was counted in, what was
 * paid (captured) and what went back to the payer (released). Pure functions only, no RPC: the server layer feeds
 * them logs and block times, the page and the CSV read the result. Unknown values stay null; nothing is guessed.
 */
import { decodeEventLog, getAddress, type Address, type Hex } from 'viem';
import { checkweighOperatorAbi, goodsReceiptAbi, mandateRegistryAbi } from '@checkweigh/sdk';
import { hexLabel } from './format';

/** A log as returned by eth_getLogs (hex quantities) or by viem (bigint/number), or as stored in a JSON fixture. */
export interface RawLog {
  address: string;
  topics: readonly Hex[];
  data: Hex;
  blockNumber: bigint | number | string | null;
  transactionHash: Hex | null;
  logIndex: number | string | bigint | null;
}

/** Where an event sits on the chain. */
export interface LogRef {
  tx: Hex;
  block: bigint;
  logIndex: number;
}

export type StatementEvent =
  | { name: 'Held'; pih: Hex; payer: Address; receiver: Address; amount: bigint; ref: LogRef }
  | { name: 'Captured'; pih: Hex; amount: bigint; fee: bigint; ref: LogRef }
  | { name: 'Released'; pih: Hex; amount: bigint; ref: LogRef }
  | { name: 'Closed'; pih: Hex; capturedTotal: bigint; orderTotal: bigint; fillRate: number; ref: LogRef }
  | { name: 'ReceiptRecorded'; pih: Hex; seq: number; value: bigint; complete: boolean; arbitrated: boolean; ref: LogRef }
  | { name: 'DisputeOpened'; pih: Hex; reason: string; ref: LogRef }
  | {
      name: 'PaymentMandatePresented';
      pih: Hex;
      mandateId: Hex;
      checkoutHash: Hex;
      orderRef: string;
      merchantId: bigint;
      amount: bigint;
      ref: LogRef;
    };

export interface StatementContracts {
  checkweighOperator: string;
  goodsReceipt: string;
  mandateRegistry: string;
}

/** payment seen: held, nothing captured yet · payment final: the supplier was paid · released: all of it went back · disputed: held, nothing arrived */
export type OrderStatus = 'payment_seen' | 'payment_final' | 'released' | 'disputed';

export const STATUS_WORDS: Record<OrderStatus, string> = {
  payment_seen: 'Payment seen',
  payment_final: 'Payment final',
  released: 'Released',
  disputed: 'Disputed',
};

export interface StatementOrder {
  /** paymentInfoHash: the order's id in the escrow */
  orderId: Hex;
  checkoutHash: Hex | null;
  /** the supplier's own order reference, from the signed cart */
  orderRef: string | null;
  mandateId: Hex | null;
  payer: Address;
  payee: Address;
  held: bigint;
  /** order total from the cart (or the close-out), null until known */
  orderTotal: bigint | null;
  /** value of the latest count-in, null when nothing was counted in */
  countedIn: bigint | null;
  countedComplete: boolean | null;
  /** gross captured from the hold, fee included */
  captured: bigint;
  fee: bigint;
  released: bigint;
  /** still in the escrow: held − captured − released */
  outstanding: bigint;
  /** captured ÷ ordered, in percent, written when the order closed */
  fillRate: number | null;
  closed: boolean;
  status: OrderStatus;
  disputeReason: string | null;
  hold: LogRef & { time: number | null };
  /** the event that made the money final: the last capture, or the release when nothing was paid */
  final: (LogRef & { time: number | null }) | null;
  capture: LogRef | null;
  release: LogRef | null;
  close: LogRef | null;
  receipt: LogRef | null;
  dispute: LogRef | null;
}

export interface StatementTotals {
  orders: number;
  closed: number;
  held: bigint;
  captured: bigint;
  fee: bigint;
  released: bigint;
  outstanding: bigint;
  /** mean fill rate over closed orders, in percent; null when none closed */
  averageFillRate: number | null;
}

const lower = (s: string) => s.toLowerCase();

function quantity(v: bigint | number | string | null): bigint | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v) : null;
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}

const NAMES = new Set(['Held', 'Captured', 'Released', 'Closed', 'ReceiptRecorded', 'DisputeOpened', 'PaymentMandatePresented']);

/** Decode the operator, receipt and registry logs a statement is made of; anything else (or malformed) is skipped. */
export function decodeStatementLogs(logs: readonly RawLog[], contracts: StatementContracts): StatementEvent[] {
  const abiFor = new Map<string, readonly unknown[]>([
    [lower(contracts.checkweighOperator), checkweighOperatorAbi],
    [lower(contracts.goodsReceipt), goodsReceiptAbi],
    [lower(contracts.mandateRegistry), mandateRegistryAbi],
  ]);
  const out: StatementEvent[] = [];
  for (const log of logs) {
    const abi = abiFor.get(lower(log.address));
    const block = quantity(log.blockNumber);
    const index = quantity(log.logIndex);
    if (!abi || block === null || index === null || !log.transactionHash || log.topics.length === 0) continue;
    let decoded: { eventName: string; args: Record<string, unknown> };
    try {
      decoded = decodeEventLog({
        abi: abi as typeof checkweighOperatorAbi,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
        strict: true,
      }) as unknown as { eventName: string; args: Record<string, unknown> };
    } catch {
      continue;
    }
    if (!NAMES.has(decoded.eventName)) continue;
    const a = decoded.args;
    const ref: LogRef = { tx: lower(log.transactionHash) as Hex, block, logIndex: Number(index) };
    const pih = lower(String(a.paymentInfoHash)) as Hex;
    switch (decoded.eventName) {
      case 'Held':
        out.push({
          name: 'Held',
          pih,
          payer: getAddress(String(a.payer)),
          receiver: getAddress(String(a.receiver)),
          amount: a.amount as bigint,
          ref,
        });
        break;
      case 'Captured':
        out.push({ name: 'Captured', pih, amount: a.amount as bigint, fee: a.feeAmount as bigint, ref });
        break;
      case 'Released':
        out.push({ name: 'Released', pih, amount: a.amount as bigint, ref });
        break;
      case 'Closed':
        out.push({
          name: 'Closed',
          pih,
          capturedTotal: a.capturedTotal as bigint,
          orderTotal: a.orderTotal as bigint,
          fillRate: Number(a.fillRate),
          ref,
        });
        break;
      case 'ReceiptRecorded':
        out.push({
          name: 'ReceiptRecorded',
          pih,
          seq: Number(a.seq),
          value: BigInt(a.value as bigint),
          complete: Boolean(a.complete),
          arbitrated: Boolean(a.arbitrated),
          ref,
        });
        break;
      case 'DisputeOpened':
        out.push({ name: 'DisputeOpened', pih, reason: hexLabel(String(a.reason)), ref });
        break;
      case 'PaymentMandatePresented':
        out.push({
          name: 'PaymentMandatePresented',
          pih,
          mandateId: lower(String(a.mandateId)) as Hex,
          checkoutHash: lower(String(a.checkoutHash)) as Hex,
          orderRef: hexLabel(String(a.orderRef)),
          merchantId: BigInt(a.merchantId as bigint),
          amount: BigInt(a.amount as bigint),
          ref,
        });
        break;
    }
  }
  return out;
}

const byChain = (x: LogRef, y: LogRef) => (x.block === y.block ? x.logIndex - y.logIndex : x.block < y.block ? -1 : 1);

/**
 * Fold decoded events into one order per hold. Only holds paid to `payee` count when it is given; events for
 * other orders are ignored. Orders come back newest first. `times` maps block numbers to unix seconds.
 */
export function foldOrders(
  events: readonly StatementEvent[],
  opts: { payee?: string; times?: ReadonlyMap<bigint, number> } = {},
): StatementOrder[] {
  const sorted = [...events].sort((x, y) => byChain(x.ref, y.ref));
  const time = (b: bigint) => opts.times?.get(b) ?? null;
  const orders = new Map<string, StatementOrder>();
  for (const e of sorted) {
    if (e.name !== 'Held' || orders.has(e.pih)) continue;
    if (opts.payee && lower(e.receiver) !== lower(opts.payee)) continue;
    orders.set(e.pih, {
      orderId: e.pih,
      checkoutHash: null,
      orderRef: null,
      mandateId: null,
      payer: e.payer,
      payee: e.receiver,
      held: e.amount,
      orderTotal: null,
      countedIn: null,
      countedComplete: null,
      captured: 0n,
      fee: 0n,
      released: 0n,
      outstanding: e.amount,
      fillRate: null,
      closed: false,
      status: 'payment_seen',
      disputeReason: null,
      hold: { ...e.ref, time: time(e.ref.block) },
      final: null,
      capture: null,
      release: null,
      close: null,
      receipt: null,
      dispute: null,
    });
  }
  const seq = new Map<string, number>();
  for (const e of sorted) {
    const o = orders.get(e.pih);
    if (!o) continue;
    switch (e.name) {
      case 'Captured':
        o.captured += e.amount;
        o.fee += e.fee;
        o.capture = e.ref;
        break;
      case 'Released':
        o.released += e.amount;
        o.release = e.ref;
        break;
      case 'Closed':
        if (!o.closed) {
          o.closed = true;
          o.close = e.ref;
          o.fillRate = e.fillRate;
          o.orderTotal = e.orderTotal;
        }
        break;
      case 'ReceiptRecorded':
        // the latest receipt (highest sequence) is the one the capture is checked against
        if (e.seq >= (seq.get(e.pih) ?? -1)) {
          seq.set(e.pih, e.seq);
          o.countedIn = e.value;
          o.countedComplete = e.complete;
          o.receipt = e.ref;
        }
        break;
      case 'DisputeOpened':
        if (!o.dispute) {
          o.dispute = e.ref;
          o.disputeReason = e.reason || null;
        }
        break;
      case 'PaymentMandatePresented':
        o.checkoutHash = e.checkoutHash;
        o.orderRef = e.orderRef || null;
        o.mandateId = e.mandateId;
        o.orderTotal ??= e.amount;
        break;
    }
  }
  for (const o of orders.values()) {
    o.outstanding = o.held - o.captured - o.released;
    let final: LogRef | null = null;
    if (o.captured > 0n) {
      o.status = 'payment_final';
      final = o.capture;
    } else if (o.closed || o.released > 0n) {
      o.status = 'released';
      final = o.release ?? o.close;
    } else if (o.dispute) {
      o.status = 'disputed';
    }
    o.final = final ? { ...final, time: time(final.block) } : null;
  }
  return [...orders.values()].sort((x, y) => byChain(y.hold, x.hold));
}

export function statementTotals(orders: readonly StatementOrder[]): StatementTotals {
  const closed = orders.filter((o) => o.closed && o.fillRate !== null);
  const sum = (f: (o: StatementOrder) => bigint) => orders.reduce((s, o) => s + f(o), 0n);
  return {
    orders: orders.length,
    closed: closed.length,
    held: sum((o) => o.held),
    captured: sum((o) => o.captured),
    fee: sum((o) => o.fee),
    released: sum((o) => o.released),
    outstanding: sum((o) => o.outstanding),
    averageFillRate: closed.length ? closed.reduce((s, o) => s + (o.fillRate ?? 0), 0) / closed.length : null,
  };
}

// ── CSV ──────────────────────────────────────────────────────────────────

export const CSV_COLUMNS = [
  'order_id',
  'checkout_hash',
  'chain_id',
  'token',
  'decimals',
  'payer',
  'payee',
  'held_base_units',
  'captured_base_units',
  'fee_base_units',
  'released_base_units',
  'status',
  'hold_tx',
  'hold_block',
  'hold_log_index',
  'hold_time',
  'final_tx',
  'final_block',
  'final_log_index',
  'final_time',
  'receipt_tx',
  'dispute_tx',
] as const;

/** RFC 4180: quote a field holding a comma, a double quote, a line break or edge spaces; double inner quotes. */
export function csvField(value: string | number | bigint | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Unix seconds to ISO 8601 UTC without milliseconds; empty when unknown. */
export const isoTime = (t: number | null | undefined) =>
  t === null || t === undefined ? '' : new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The statement as CSV: one header row, then one row per order in chain order (oldest first). Amounts are integer
 * base units; `decimals` says where the point goes. Lines end with CRLF.
 */
export function statementCsv(
  orders: readonly StatementOrder[],
  meta: { chainId: number; token: string; decimals: number },
): string {
  const rows = [...orders].sort((x, y) => byChain(x.hold, y.hold));
  const lines = [CSV_COLUMNS.join(',')];
  for (const o of rows) {
    const record: Record<(typeof CSV_COLUMNS)[number], string | number | bigint | null> = {
      order_id: o.orderId,
      checkout_hash: o.checkoutHash,
      chain_id: meta.chainId,
      token: meta.token,
      decimals: meta.decimals,
      payer: o.payer,
      payee: o.payee,
      held_base_units: o.held,
      captured_base_units: o.captured,
      fee_base_units: o.fee,
      released_base_units: o.released,
      status: o.status,
      hold_tx: o.hold.tx,
      hold_block: o.hold.block,
      hold_log_index: o.hold.logIndex,
      hold_time: isoTime(o.hold.time),
      final_tx: o.final?.tx ?? null,
      final_block: o.final?.block ?? null,
      final_log_index: o.final?.logIndex ?? null,
      final_time: o.final ? isoTime(o.final.time) : null,
      receipt_tx: o.receipt?.tx ?? null,
      dispute_tx: o.dispute?.tx ?? null,
    };
    lines.push(CSV_COLUMNS.map((c) => csvField(record[c])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
