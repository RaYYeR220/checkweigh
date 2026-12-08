import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';
// the recorded logs come from the first (v1) deployment, so they are decoded against its addresses
import deployment from '../../../deployments/aevum-testnet-v1.json';
import fixture from '../../../deployments/aevum-testnet-v1.fixture.json';
import {
  CSV_COLUMNS,
  csvField,
  decodeStatementLogs,
  foldOrders,
  isoTime,
  statementCsv,
  statementTotals,
  type LogRef,
  type RawLog,
  type StatementEvent,
} from '../lib/statement';
// every statement log of the v1 deployment on QDay Aevum testnet, from its deployment block to 5,174,715, exactly as eth_getLogs returned them
import logs from './fixtures/aevum-statement-logs.json';

const contracts = {
  checkweighOperator: deployment.checkweighOperator,
  goodsReceipt: deployment.goodsReceipt,
  mandateRegistry: deployment.mandateRegistry,
};
const wallet = (slug: keyof typeof fixture.suppliers) => fixture.suppliers[slug].wallet;
const events = decodeStatementLogs(logs as RawLog[], contracts);
const meta = { chainId: deployment.chainId, token: deployment.tUSD8, decimals: 6 };

describe('decodeStatementLogs', () => {
  it('decodes every operator, receipt and registry event from raw RPC logs', () => {
    const count = (name: StatementEvent['name']) => events.filter((e) => e.name === name).length;
    expect(events).toHaveLength(logs.length);
    expect(count('Held')).toBe(10);
    expect(count('PaymentMandatePresented')).toBe(10);
    expect(count('Closed')).toBe(10);
    expect(count('DisputeOpened')).toBe(2);
    expect(count('ReceiptRecorded')).toBe(8);
  });

  it('skips logs from other contracts, unknown events and pending logs', () => {
    const held = (logs as RawLog[]).find((l) => l.topics.length === 4 && l.address.toLowerCase() === contracts.checkweighOperator.toLowerCase())!;
    const out = decodeStatementLogs(
      [
        { ...held, address: '0x0000000000000000000000000000000000000001' },
        { ...held, topics: [`0x${'ab'.repeat(32)}` as Hex, ...held.topics.slice(1)] },
        { ...held, blockNumber: null },
        { ...held, data: '0x' },
      ],
      contracts,
    );
    expect(out).toEqual([]);
  });
});

describe('foldOrders on live Aevum logs', () => {
  it('folds Harbour Roast: six holds, every one closed, newest first', () => {
    const orders = foldOrders(events, { payee: wallet('harbour-roast') });
    expect(orders).toHaveLength(6);
    expect(orders.every((o) => o.payee === wallet('harbour-roast') && o.payer === fixture.cafe.account)).toBe(true);
    expect(orders.map((o) => o.hold.block)).toEqual([...orders.map((o) => o.hold.block)].sort((a, b) => (a > b ? -1 : 1)));

    // the last night: 8 of 10 bags counted in, captured in one transaction, the rest released in a later one
    const o = orders[0];
    expect(o.orderId).toBe('0xfe6d3af9e78ecdb859eacd0f2de6bc3a25ae85bf88b3dc208e951db2a05f3274');
    expect(o.orderRef).toBe('ORD-HR-897951C8');
    expect(o.checkoutHash).toBe('0x4f14f53fe1fa40ab887d29f2b0803a0f3d87413d6cb6b5b6945d4a4a73f78057');
    expect(o.held).toBe(200_000n);
    expect(o.orderTotal).toBe(200_000n);
    expect(o.countedIn).toBe(160_000n);
    expect(o.countedComplete).toBe(false);
    expect(o.captured).toBe(160_000n);
    expect(o.fee).toBe(800n);
    expect(o.released).toBe(40_000n);
    expect(o.outstanding).toBe(0n);
    expect(o.fillRate).toBe(80);
    expect(o.status).toBe('payment_final');
    expect(o.capture?.tx.startsWith('0x2f08ba90')).toBe(true);
    expect(o.release?.tx.startsWith('0xe94cda13')).toBe(true);
    expect(o.final).toMatchObject({ tx: o.capture!.tx, block: 5_174_110n, logIndex: 3, time: null });

    const t = statementTotals(orders);
    expect(t).toMatchObject({ orders: 6, closed: 6, held: 1_200_000n, captured: 1_040_000n, fee: 5_200n, released: 160_000n, outstanding: 0n });
    expect(t.averageFillRate).toBeCloseTo((100 + 80 + 80 + 100 + 80 + 80) / 6);
  });

  it('folds Pak Shing Paper: nothing arrived, disputed, the whole hold released', () => {
    const orders = foldOrders(events, { payee: wallet('pak-shing-paper') });
    expect(orders).toHaveLength(2);
    for (const o of orders) {
      expect(o.status).toBe('released');
      expect(o.captured).toBe(0n);
      expect(o.released).toBe(o.held);
      expect(o.countedIn).toBeNull();
      expect(o.dispute).not.toBeNull();
      expect(o.disputeReason).toBe('nothing arrived');
      expect(o.final).toMatchObject({ tx: o.release!.tx });
      expect(o.fillRate).toBe(0);
    }
    expect(statementTotals(orders)).toMatchObject({ held: 80_000n, captured: 0n, released: 80_000n, averageFillRate: 0 });
  });

  it('folds Kowloon Dairy Co in full and finds nothing for the lookalike', () => {
    const dairy = foldOrders(events, { payee: wallet('kowloon-dairy') });
    expect(dairy.map((o) => [o.status, o.captured, o.released, o.fillRate])).toEqual([
      ['payment_final', 120_000n, 0n, 100],
      ['payment_final', 120_000n, 0n, 100],
    ]);
    expect(foldOrders(events, { payee: wallet('harbor-roast') })).toEqual([]);
  });

  it('without a payee, folds every hold once', () => {
    expect(foldOrders(events)).toHaveLength(10);
  });

  it('stamps hold and final times from block times, and leaves unknown times null', () => {
    const [o] = foldOrders(events, { payee: wallet('harbour-roast'), times: new Map([[5_174_099n, 1_796_710_316]]) });
    expect(o.hold.time).toBe(1_796_710_316);
    expect(o.final?.time).toBeNull();
  });
});

describe('foldOrders on open orders', () => {
  const PIH = `0x${'11'.repeat(32)}` as Hex;
  const payer = '0x9b7AB5625425C14100bd6bb1c9164d915E90B95d' as const;
  const receiver = '0x1C5eF5B5e007700251A91b4ecD2bCd6eC932685F' as const;
  const ref = (block: number, logIndex = 0, tx = block): LogRef => ({ tx: `0x${tx.toString(16).padStart(64, '0')}` as Hex, block: BigInt(block), logIndex });
  const held: StatementEvent = { name: 'Held', pih: PIH, payer, receiver, amount: 200_000n, ref: ref(10, 6) };

  it('a hold alone is a payment seen', () => {
    const [o] = foldOrders([held]);
    expect(o).toMatchObject({ status: 'payment_seen', captured: 0n, released: 0n, outstanding: 200_000n, final: null, closed: false });
  });

  it('a dispute with nothing settled yet is disputed', () => {
    const [o] = foldOrders([held, { name: 'DisputeOpened', pih: PIH, reason: 'nothing arrived', ref: ref(12) }]);
    expect(o.status).toBe('disputed');
    expect(o.dispute?.block).toBe(12n);
    expect(o.final).toBeNull();
  });

  it('a capture before close-out is final for what was paid, the rest still held; the latest receipt counts', () => {
    const [o] = foldOrders([
      { name: 'Captured', pih: PIH, amount: 100_000n, fee: 500n, ref: ref(20, 3) },
      { name: 'ReceiptRecorded', pih: PIH, seq: 2, value: 100_000n, complete: false, arbitrated: false, ref: ref(18) },
      held,
      { name: 'ReceiptRecorded', pih: PIH, seq: 1, value: 60_000n, complete: false, arbitrated: false, ref: ref(15) },
    ]);
    expect(o).toMatchObject({ status: 'payment_final', captured: 100_000n, fee: 500n, outstanding: 100_000n, countedIn: 100_000n, closed: false });
    expect(o.receipt?.block).toBe(18n);
    expect(o.final).toMatchObject({ block: 20n, logIndex: 3 });
  });

  it('ignores follow-up events for orders it has no hold for', () => {
    expect(foldOrders([{ name: 'Captured', pih: PIH, amount: 1n, fee: 0n, ref: ref(20) }])).toEqual([]);
  });
});

describe('statement CSV', () => {
  const orders = foldOrders(events, {
    payee: wallet('harbour-roast'),
    times: new Map([
      // the real block times of the last order's hold and capture
      [5_174_099n, 1_796_710_316],
      [5_174_110n, 1_796_710_328],
    ]),
  });
  const csv = statementCsv(orders, meta);
  const lines = csv.split('\r\n');

  it('has one header row, one row per order and CRLF line ends', () => {
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(orders.length + 2); // header, rows, and the empty string after the final CRLF
    expect(lines.at(-1)).toBe('');
    expect(csv.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('writes rows oldest first, amounts in base units, unknowns empty', () => {
    const rows = lines.slice(1, -1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [CSV_COLUMNS[i], v])));
    expect(rows.map((r) => Number(r.hold_block))).toEqual([...rows.map((r) => Number(r.hold_block))].sort((a, b) => a - b));
    const last = rows.at(-1)!;
    expect(last).toMatchObject({
      order_id: '0xfe6d3af9e78ecdb859eacd0f2de6bc3a25ae85bf88b3dc208e951db2a05f3274',
      checkout_hash: '0x4f14f53fe1fa40ab887d29f2b0803a0f3d87413d6cb6b5b6945d4a4a73f78057',
      chain_id: '44005',
      token: '0x456569838f1d43009A91ebA4263147Afd7233483',
      decimals: '6',
      payer: fixture.cafe.account,
      payee: wallet('harbour-roast'),
      held_base_units: '200000',
      captured_base_units: '160000',
      fee_base_units: '800',
      released_base_units: '40000',
      status: 'payment_final',
      hold_block: '5174099',
      hold_log_index: '6',
      hold_time: '2026-12-08T06:11:56Z',
      final_block: '5174110',
      final_log_index: '3',
      final_time: '2026-12-08T06:12:08Z',
      dispute_tx: '',
    });
    expect(last.hold_tx).toMatch(/^0x6dbde8d1[0-9a-f]{56}$/);
    expect(last.final_tx).toMatch(/^0x2f08ba90[0-9a-f]{56}$/);
    expect(last.receipt_tx).toMatch(/^0xa530069e[0-9a-f]{56}$/);
    expect(rows[0].hold_time).toBe('');
    expect(rows[0].final_time).toBe('');
  });

  it('leaves final and receipt fields empty while an order is open', () => {
    const open = foldOrders(events.filter((e) => e.name === 'Held' || e.name === 'PaymentMandatePresented'), { payee: wallet('pak-shing-paper') });
    const row = statementCsv(open, meta).split('\r\n')[1].split(',');
    const at = (c: (typeof CSV_COLUMNS)[number]) => row[CSV_COLUMNS.indexOf(c)];
    expect(at('status')).toBe('payment_seen');
    expect([at('final_tx'), at('final_block'), at('final_log_index'), at('final_time'), at('receipt_tx'), at('dispute_tx')]).toEqual(['', '', '', '', '', '']);
    expect(at('captured_base_units')).toBe('0');
  });

  it('an empty statement is just the header', () => {
    expect(statementCsv([], meta)).toBe(`${CSV_COLUMNS.join(',')}\r\n`);
  });

  it('quotes fields the RFC 4180 way', () => {
    expect(csvField('0xabc')).toBe('0xabc');
    expect(csvField(42n)).toBe('42');
    expect(csvField(null)).toBe('');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "when"')).toBe('"say ""when"""');
    expect(csvField('two\r\nlines')).toBe('"two\r\nlines"');
    expect(csvField(' padded')).toBe('" padded"');
  });

  it('writes times as ISO 8601 UTC without milliseconds', () => {
    expect(isoTime(0)).toBe('1970-01-01T00:00:00Z');
    expect(isoTime(null)).toBe('');
  });
});
