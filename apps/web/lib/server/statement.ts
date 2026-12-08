import 'server-only';
import { createPublicClient, encodeEventTopics, http, pad, type Address, type Hex, type PublicClient } from 'viem';
import { AEVUM, checkweighOperatorAbi, goodsReceiptAbi, mandateRegistryAbi } from '@checkweigh/sdk';
import {
  decodeStatementLogs,
  foldOrders,
  statementTotals,
  type RawLog,
  type StatementEvent,
  type StatementOrder,
  type StatementTotals,
} from '../statement';
import type { SupplierView } from '../types';
import { world } from './config';
import { suppliers } from './view';

/**
 * Suppliers' orders, read from chain logs only: holds paid to their wallets (`Held` filtered by the receiver topic),
 * then the captures, releases, close-outs, count-ins, disputes and presented mandates of those holds (filtered by
 * the order id topic). There is no database: the scan lives in this process's memory for a few seconds and the next
 * read extends it from the last block it covered.
 */

/** The public Aevum RPC serves at most 1000 blocks per eth_getLogs. */
const PAGE = 1000n;
/** At most this many RPC calls in flight per process. */
const CONCURRENCY = 6;
/** How long a scan is served before the next read extends it. */
const TTL_MS = 15_000;
/** Order ids per topic filter. */
const GROUP = 100;
/** How far before a hold its payment mandate may have been presented (same transaction in practice). */
const PRESENT_LOOKBACK = 999n;
/** Blocks re-read on every extension, in case the RPC served the newest blocks before their logs were indexed. */
const OVERLAP = 10n;
/** Scan window when a deployment has no start block (a local fork). */
const FALLBACK_WINDOW = 20_000n;
export const TOKEN_DECIMALS = 6;

export interface SupplierStatement {
  supplier: SupplierView;
  orders: StatementOrder[];
  totals: StatementTotals;
  chainId: number;
  token: Address;
  fromBlock: bigint;
  toBlock: bigint;
  /** when the chain was last read, ms since epoch */
  readAt: number;
  /** set when the latest read failed and an earlier one is shown */
  stale?: string;
}

export class StatementReadError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
  }
}

interface Scan {
  /** wallets whose holds this scan follows, lowercased */
  payees: Set<string>;
  fromBlock: bigint;
  /** last block covered */
  scannedTo: bigint;
  events: Map<string, StatementEvent>;
  /** order id → block of its hold */
  holds: Map<Hex, bigint>;
  /** orders with a close-out: nothing more can move */
  closed: Set<Hex>;
  readAt: number;
}

/**
 * Process-wide state. Pages and route handlers are bundled separately, so module-level variables would give each its
 * own cache and its own concurrency limit; one store on globalThis keeps a single scan and a single limit.
 */
interface Store {
  client?: PublicClient;
  active: number;
  queue: (() => void)[];
  scans: Map<string, Scan>;
  inflight: Map<string, Promise<Scan>>;
  /** block number → unix seconds; blocks never change */
  blockTimes: Map<bigint, number>;
}
const store: Store = ((globalThis as { __checkweighStatements?: Store }).__checkweighStatements ??= {
  active: 0,
  queue: [],
  scans: new Map(),
  inflight: new Map(),
  blockTimes: new Map(),
});

// ── RPC plumbing ─────────────────────────────────────────────────────────

/** A client without transport retries: retries happen here, per call, with backoff. */
function rpc(): PublicClient {
  store.client ??= createPublicClient({ transport: http(world().rpcUrl, { timeout: 15_000, retryCount: 0 }) }) as PublicClient;
  return store.client;
}

/** Run `fn` when one of the CONCURRENCY slots is free; a finished call hands its slot to the next in line. */
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (store.active < CONCURRENCY) store.active++;
  else await new Promise<void>((resolve) => store.queue.push(resolve));
  try {
    return await fn();
  } finally {
    const next = store.queue.shift();
    if (next) next();
    else store.active--;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await slot(fn);
    } catch (err) {
      last = err;
      if (i < attempts - 1) await sleep(400 * 3 ** i);
    }
  }
  throw new StatementReadError(`Could not read ${what} from QDay Aevum.`, last);
}

type Topic = Hex | Hex[] | null;

function getLogs(address: Address | Address[], topics: Topic[], fromBlock: bigint, toBlock: bigint): Promise<RawLog[]> {
  return withRetry(`logs for blocks ${fromBlock}–${toBlock}`, () =>
    rpc().request({
      method: 'eth_getLogs',
      params: [{ address, topics, fromBlock: `0x${fromBlock.toString(16)}`, toBlock: `0x${toBlock.toString(16)}` }],
    }) as Promise<RawLog[]>,
  );
}

/** Split [from, to] into pages of at most PAGE blocks. */
function pages(from: bigint, to: bigint): [bigint, bigint][] {
  const out: [bigint, bigint][] = [];
  for (let a = from; a <= to; a += PAGE) out.push([a, a + PAGE - 1n > to ? to : a + PAGE - 1n]);
  return out;
}

/** Merge block ranges that touch or overlap. */
function merge(ranges: [bigint, bigint][]): [bigint, bigint][] {
  const sorted = [...ranges].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const out: [bigint, bigint][] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1] + 1n) last[1] = b > last[1] ? b : last[1];
    else out.push([a, b]);
  }
  return out;
}

/** eth_getLogs over every page of the given ranges, concurrently under the shared limit. */
async function scan(ranges: [bigint, bigint][], read: (a: bigint, b: bigint) => Promise<RawLog[]>): Promise<RawLog[]> {
  const all = merge(ranges).flatMap(([a, b]) => pages(a, b));
  return (await Promise.all(all.map(([a, b]) => read(a, b)))).flat();
}

const chunks = <T>(xs: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += GROUP) out.push(xs.slice(i, i + GROUP));
  return out;
};

const topic = (abi: readonly unknown[], eventName: string) => (encodeEventTopics({ abi, eventName } as never) as Hex[])[0];

const T = {
  held: topic(checkweighOperatorAbi, 'Held'),
  followUps: [
    topic(checkweighOperatorAbi, 'Captured'),
    topic(checkweighOperatorAbi, 'Released'),
    topic(checkweighOperatorAbi, 'Closed'),
    topic(goodsReceiptAbi, 'ReceiptRecorded'),
    topic(goodsReceiptAbi, 'DisputeOpened'),
  ],
  presented: topic(mandateRegistryAbi, 'PaymentMandatePresented'),
};

async function fillBlockTimes(blocks: Iterable<bigint>): Promise<void> {
  const missing = [...new Set(blocks)].filter((b) => !store.blockTimes.has(b));
  await Promise.all(
    missing.map(async (b) => {
      try {
        const block = await withRetry(`block ${b}`, () => rpc().getBlock({ blockNumber: b }));
        store.blockTimes.set(b, Number(block.timestamp));
      } catch {
        // unknown stays unknown: the page shows "—" and the CSV leaves the time empty
      }
    }),
  );
}

// ── scans ────────────────────────────────────────────────────────────────

function contracts() {
  const d = world().deployment;
  return { checkweighOperator: d.checkweighOperator, goodsReceipt: d.goodsReceipt, mandateRegistry: d.mandateRegistry };
}

function addEvents(s: Scan, logs: RawLog[]) {
  for (const e of decodeStatementLogs(logs, contracts())) {
    s.events.set(`${e.ref.tx}:${e.ref.logIndex}`, e);
    if (e.name === 'Held' && s.payees.has(e.receiver.toLowerCase()) && !s.holds.has(e.pih)) s.holds.set(e.pih, e.ref.block);
    if (e.name === 'Closed') s.closed.add(e.pih);
  }
}

/** Extend a scan (or start one) to the latest block. Returns a new Scan; the previous one is never mutated. */
async function extend(payees: Address[], prev: Scan | undefined): Promise<Scan> {
  const d = world().deployment;
  const latest = await withRetry('the latest block', () => rpc().getBlockNumber());
  const start = d.startBlock !== undefined ? BigInt(d.startBlock) : latest > FALLBACK_WINDOW ? latest - FALLBACK_WINDOW : 0n;
  const s: Scan = prev
    ? { ...prev, events: new Map(prev.events), holds: new Map(prev.holds), closed: new Set(prev.closed) }
    : {
        payees: new Set(payees.map((p) => p.toLowerCase())),
        fromBlock: start,
        scannedTo: start - 1n,
        events: new Map(),
        holds: new Map(),
        closed: new Set(),
        readAt: 0,
      };
  // events are keyed by transaction and log index, so re-reading the overlap never counts anything twice
  const next = s.scannedTo + 1n;
  const from = next - OVERLAP > s.fromBlock ? next - OVERLAP : s.fromBlock;
  if (from <= latest) {
    // 1. new holds paid to these wallets: the receiver is Held's third indexed topic
    const receivers = payees.map((p) => pad(p.toLowerCase() as Hex, { size: 32 }));
    const before = new Set(s.holds.keys());
    addEvents(s, await scan([[from, latest]], (a, b) => getLogs(d.checkweighOperator, [T.held, null, null, receivers], a, b)));
    const fresh = [...s.holds].filter(([pih]) => !before.has(pih));

    // 2. what happened to them, by order id (the first topic): captures, releases, close-outs, count-ins, disputes.
    //    Events before `from` were read by earlier scans, nothing happens to an order before its hold, and an order
    //    that closed can no longer move money, so only open orders are followed.
    const open = [...s.holds].filter(([pih]) => !s.closed.has(pih));
    if (open.length) {
      const firstHold = open.reduce((m, [, b]) => (b < m ? b : m), latest);
      const followFrom = firstHold > from ? firstHold : from;
      for (const ids of chunks(open.map(([pih]) => pih))) {
        addEvents(s, await scan([[followFrom, latest]], (a, b) => getLogs([d.checkweighOperator, d.goodsReceipt], [T.followUps, ids], a, b)));
      }
    }

    // 3. each new order's presented payment mandate (checkout hash, order reference), by order id (the third
    //    topic): presented in the hold's own transaction in practice, so only the blocks just before each hold
    if (fresh.length) {
      const windows = fresh.map(([, b]): [bigint, bigint] => [b - PRESENT_LOOKBACK > s.fromBlock ? b - PRESENT_LOOKBACK : s.fromBlock, b]);
      for (const ids of chunks(fresh.map(([pih]) => pih))) {
        addEvents(s, await scan(windows, (a, b) => getLogs(d.mandateRegistry, [T.presented, null, null, ids], a, b)));
      }
    }
    s.scannedTo = latest;
  }
  s.readAt = Date.now();
  return s;
}

/** The current scan for a set of wallets: cached for TTL_MS, one refresh at a time, the last good scan if a refresh fails. */
async function scanFor(payees: Address[]): Promise<{ scan: Scan; stale?: string }> {
  const key = payees.map((p) => p.toLowerCase()).sort().join(',');
  const prev = store.scans.get(key);
  if (prev && Date.now() - prev.readAt < TTL_MS) return { scan: prev };
  let p = store.inflight.get(key);
  if (!p) {
    p = extend(payees, prev).then((s) => {
      store.scans.set(key, s);
      return s;
    });
    store.inflight.set(key, p);
    p.finally(() => store.inflight.delete(key)).catch(() => {});
  }
  try {
    return { scan: await p };
  } catch (err) {
    if (prev) {
      console.error('[statement] refresh failed, showing the last read', err);
      return { scan: prev, stale: 'The latest blocks could not be read just now; this is the statement as of the last block shown.' };
    }
    throw err instanceof StatementReadError ? err : new StatementReadError('Could not read the statement from QDay Aevum.', err);
  }
}

export function supplierBySlug(slug: string): SupplierView | undefined {
  return suppliers().find((s) => s.slug === slug);
}

/** Every supplier's wallet is followed in one pass, so the first statement read also serves the others. */
const trackedWallets = (also: string): Address[] => {
  const all = suppliers().map((s) => s.wallet.toLowerCase());
  return [...new Set([...all, also.toLowerCase()])] as Address[];
};

/** Everything a supplier's statement shows, from chain logs. Throws StatementReadError when nothing could be read. */
export async function supplierStatement(supplier: SupplierView): Promise<SupplierStatement> {
  const w = world();
  const { scan: s, stale } = await scanFor(trackedWallets(supplier.wallet));
  const untimed = foldOrders([...s.events.values()], { payee: supplier.wallet });
  await fillBlockTimes(untimed.flatMap((o) => [o.hold.block, ...(o.final ? [o.final.block] : [])]));
  const orders = foldOrders([...s.events.values()], { payee: supplier.wallet, times: store.blockTimes });
  return {
    supplier,
    orders,
    totals: statementTotals(orders),
    chainId: w.deployment.chainId,
    token: (w.deployment.tUSD8 ?? AEVUM.tUSD8) as Address,
    fromBlock: s.fromBlock,
    toBlock: s.scannedTo,
    readAt: s.readAt,
    stale,
  };
}
