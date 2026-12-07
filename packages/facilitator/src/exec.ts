import {
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi,
  type AbiEvent,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
  type TransactionReceipt,
} from 'viem';
import { AEVUM } from '@checkweigh/sdk';
import { reasonFromError, reasonFromRevert, SIMULATION_FAILED } from './errors.js';
import { ReceiptTimeoutError, type Relayer } from './relayer.js';

export const multicall3Abi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
]);

export const MULTICALL3: Address = AEVUM.multicall3;
/** Aevum blocks carry 30M gas; nothing Checkweigh relays may ask for more than this. */
export const MAX_RELAY_GAS = 25_000_000n;
const FALLBACK_GAS = 3_000_000n;

export interface Call {
  target: Address;
  callData: Hex;
}

/**
 * Simulates the calls from the relayer, in order, as one `eth_call`. A single call goes straight to its target;
 * several go through Multicall3 with `allowFailure` on, so the first failing call's own revert data comes back
 * (Multicall3 would otherwise replace it with "call failed"). Returns the decoded reason, or undefined when all
 * calls succeed.
 */
export async function simulate(relayer: Relayer, calls: Call[]): Promise<string | undefined> {
  if (calls.length === 1) {
    try {
      await relayer.client.call({ account: relayer.address, to: calls[0].target, data: calls[0].callData });
      return undefined;
    } catch (err) {
      return reasonFromError(err);
    }
  }
  let ret: Hex | undefined;
  try {
    ({ data: ret } = await relayer.client.call({
      account: relayer.address,
      to: MULTICALL3,
      data: encodeFunctionData({
        abi: multicall3Abi,
        functionName: 'aggregate3',
        args: [calls.map((c) => ({ target: c.target, allowFailure: true, callData: c.callData }))],
      }),
    }));
  } catch (err) {
    return reasonFromError(err);
  }
  if (!ret) return SIMULATION_FAILED;
  const results = decodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', data: ret });
  const failed = results.find((r) => !r.success);
  return failed ? reasonFromRevert(failed.returnData) : undefined;
}

/** The transaction that runs the calls atomically: direct for one call, Multicall3 (no failure allowed) for more. */
export function txFor(calls: Call[]): { to: Address; data: Hex } {
  if (calls.length === 1) return { to: calls[0].target, data: calls[0].callData };
  return {
    to: MULTICALL3,
    data: encodeFunctionData({
      abi: multicall3Abi,
      functionName: 'aggregate3',
      args: [calls.map((c) => ({ target: c.target, allowFailure: false, callData: c.callData }))],
    }),
  };
}

/** Explicit gas limit: the node's estimate plus 30 %, capped below the block limit. */
export async function gasFor(relayer: Relayer, tx: { to: Address; data: Hex }): Promise<bigint> {
  try {
    const est = await relayer.client.estimateGas({ account: relayer.address, to: tx.to, data: tx.data });
    const gas = (est * 13n) / 10n + 50_000n;
    return gas > MAX_RELAY_GAS ? MAX_RELAY_GAS : gas;
  } catch {
    return FALLBACK_GAS;
  }
}

export type ExecResult =
  | { ok: true; receipt: TransactionReceipt }
  | { ok: false; reason: string; transaction?: Hex };

/**
 * Simulate, then send and wait. Must run inside `relayer.exclusive`. A reverted simulation never reaches the
 * chain; a sent transaction is only reported as done once its receipt says so.
 */
export async function execute(relayer: Relayer, calls: Call[], gas?: bigint): Promise<ExecResult> {
  const reason = await simulate(relayer, calls);
  if (reason) return { ok: false, reason };
  const tx = txFor(calls);
  let hash: Hex;
  try {
    hash = await relayer.send({ ...tx, gas: gas ?? (await gasFor(relayer, tx)) });
  } catch (err) {
    const decoded = reasonFromError(err);
    return { ok: false, reason: decoded === SIMULATION_FAILED ? 'checkweigh_relay_failed' : decoded };
  }
  try {
    const receipt = await relayer.wait(hash);
    if (receipt.status !== 'success') {
      return { ok: false, reason: 'invalid_auth_capture_evm_transaction_reverted', transaction: hash };
    }
    return { ok: true, receipt };
  } catch (err) {
    // sent but not confirmed (timeout or RPC trouble): unknown, never failed — a retry finds it on chain
    if (!(err instanceof ReceiptTimeoutError)) console.error('[relayer] waiting for', hash, err);
    return { ok: false, reason: 'checkweigh_settlement_unconfirmed', transaction: hash };
  }
}

/** Timestamp of the latest block: Checkweigh's clock is the chain's, never the server's. */
export async function chainNow(client: PublicClient): Promise<number> {
  const block = await client.getBlock({ blockTag: 'latest' });
  return Number(block.timestamp);
}

/** Highest block whose timestamp is at or before `ts` (binary search between `lo` and the latest block). */
export async function blockAtOrBefore(client: PublicClient, ts: number, lo: bigint): Promise<bigint> {
  let hi = await client.getBlockNumber();
  const tsOf = async (n: bigint) => Number((await client.getBlock({ blockNumber: n })).timestamp);
  if ((await tsOf(hi)) <= ts) return hi;
  if ((await tsOf(lo)) > ts) return lo;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if ((await tsOf(mid)) <= ts) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Newest log matching the filter, walking back from `toBlock` (default: latest) to `fromBlock` in windows of at
 * most 1000 blocks — the most the public Aevum RPC serves per `eth_getLogs`.
 */
export async function findLatestLog(
  client: PublicClient,
  q: {
    address: Address;
    event: AbiEvent;
    args?: Record<string, unknown>;
    fromBlock: bigint;
    toBlock?: bigint;
    /** extra filter on non-indexed fields */
    match?: (log: Log) => boolean;
  },
): Promise<Log | undefined> {
  const window = AEVUM.maxLogRange;
  let to = q.toBlock ?? (await client.getBlockNumber());
  while (to >= q.fromBlock) {
    const from = to - (window - 1n) > q.fromBlock ? to - (window - 1n) : q.fromBlock;
    const logs = await client.getLogs({
      address: q.address,
      event: q.event,
      args: q.args as never,
      fromBlock: from,
      toBlock: to,
    });
    const hits = (q.match ? (logs as Log[]).filter(q.match) : logs) as Log[];
    if (hits.length) return hits[hits.length - 1];
    if (from === q.fromBlock) break;
    to = from - 1n;
  }
  return undefined;
}
