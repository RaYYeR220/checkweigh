import 'server-only';
import { parseAbi, parseEventLogs, type Address, type Hex, type Log, type PublicClient } from 'viem';
import {
  AEVUM,
  checkweighOperatorAbi,
  checkweighPolicyAbi,
  goodsReceiptAbi,
  mandateRegistryAbi,
  reputationRegistryAbi,
} from '@checkweigh/sdk';
import type { ActivityView, LiveState } from '../types';
import { deliverySeconds, missingKeys, publicClient, world } from './config';
import { staticWorld } from './view';

export const erc20Abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
]);

/** Public Aevum RPC serves at most 1000 blocks per eth_getLogs. */
const PAGE = 1000n;
const LOOKBACK = 5000n;

const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export async function cafeBalance(client: PublicClient = publicClient()): Promise<bigint> {
  const w = world();
  return client.readContract({
    address: (w.deployment.tUSD8 ?? AEVUM.tUSD8) as Address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [w.fixture.cafe.account],
  });
}

async function fillRates(client: PublicClient) {
  const w = world();
  const out: Record<string, { count: number; average: number } | undefined> = {};
  await Promise.all(
    Object.entries(w.fixture.suppliers).map(async ([slug, s]) => {
      try {
        const [count, value, decimals] = await client.readContract({
          address: w.deployment.reputationRegistry,
          abi: reputationRegistryAbi,
          functionName: 'getSummary',
          args: [BigInt(s.agentId), [w.deployment.checkweighOperator], 'fill-rate', 'checkweigh'],
        });
        out[slug] = count > 0n ? { count: Number(count), average: Number(value) / 10 ** Number(decimals) } : undefined;
      } catch {
        out[slug] = undefined;
      }
    }),
  );
  return out;
}

/** Holds placed by the café and what became of them, from the last ~5000 blocks of operator and receipt logs. */
async function recentActivity(client: PublicClient, latest: bigint): Promise<ActivityView[]> {
  const w = world();
  const d = w.deployment;
  const floor = BigInt(d.startBlock ?? 0);
  const from = latest - (LOOKBACK - 1n) > floor ? latest - (LOOKBACK - 1n) : floor;
  const pages: [bigint, bigint][] = [];
  for (let a = from; a <= latest; a += PAGE) pages.push([a, a + PAGE - 1n > latest ? latest : a + PAGE - 1n]);
  const logs = (
    await Promise.all(
      pages.map(([fromBlock, toBlock]) =>
        client.getLogs({ address: [d.checkweighOperator, d.goodsReceipt], fromBlock, toBlock }),
      ),
    )
  ).flat() as Log[];
  const events = parseEventLogs({ abi: [...checkweighOperatorAbi, ...goodsReceiptAbi], logs: logs as never, strict: false });
  const wallets = new Map(Object.entries(w.fixture.suppliers).map(([slug, s]) => [s.wallet.toLowerCase(), { slug, name: s.name }]));
  const byHash = new Map<string, ActivityView & { counted: boolean; closed: boolean }>();
  for (const e of events) {
    const args = e.args as Record<string, unknown>;
    const pih = String(args.paymentInfoHash ?? '').toLowerCase();
    if (e.eventName === 'Held' && eq(e.address, d.checkweighOperator) && eq(args.payer as string, w.fixture.cafe.account)) {
      const who = wallets.get(String(args.receiver).toLowerCase());
      byHash.set(pih, {
        paymentInfoHash: args.paymentInfoHash as Hex,
        supplier: who?.slug,
        supplierName: who?.name ?? String(args.receiver),
        amount: String(args.amount),
        holdTx: e.transactionHash as Hex,
        holdBlock: String(e.blockNumber),
        captured: '0',
        released: '0',
        status: 'held',
        counted: false,
        closed: false,
      });
    }
  }
  for (const e of events) {
    const args = e.args as Record<string, unknown>;
    const a = byHash.get(String(args.paymentInfoHash ?? '').toLowerCase());
    if (!a) continue;
    if (e.eventName === 'Captured') a.captured = (BigInt(a.captured) + BigInt(args.amount as bigint)).toString();
    else if (e.eventName === 'Released') a.released = (BigInt(a.released) + BigInt(args.amount as bigint)).toString();
    else if (e.eventName === 'Closed') {
      a.closed = true;
      a.closeTx = e.transactionHash as Hex;
      a.fillRate = Number(args.fillRate);
    } else if (e.eventName === 'ReceiptRecorded') a.counted = true;
    if (e.eventName === 'Captured' && !a.closeTx) a.closeTx = e.transactionHash as Hex;
  }
  return [...byHash.values()]
    .map(({ counted, closed, ...a }) => ({
      ...a,
      status: closed
        ? BigInt(a.captured) > 0n
          ? ('settled' as const)
          : ('released' as const)
        : BigInt(a.captured) > 0n
          ? ('part-paid' as const)
          : counted
            ? ('counted-in' as const)
            : ('held' as const),
    }))
    .sort((x, y) => Number(BigInt(y.holdBlock) - BigInt(x.holdBlock)))
    .slice(0, 24);
}

let cache: { at: number; value: Promise<LiveState> } | undefined;

/** Everything the app shows about the café, read from chain. Cached for a few seconds per process. */
export function liveState(fresh = false): Promise<LiveState> {
  if (!fresh && cache && Date.now() - cache.at < 3000) return cache.value;
  const value = readLiveState();
  cache = { at: Date.now(), value };
  value.catch(() => {
    if (cache?.value === value) cache = undefined;
  });
  return value;
}

async function readLiveState(): Promise<LiveState> {
  const w = world();
  const client = publicClient();
  const d = w.deployment;
  const mandateId = w.fixture.cafe.mandateId;
  const block = await client.getBlock({ blockTag: 'latest' });
  const [balance, active, remaining, fills, activity] = await Promise.all([
    cafeBalance(client),
    client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'isActive', args: [mandateId] }),
    client.readContract({ address: d.checkweighPolicy, abi: checkweighPolicyAbi, functionName: 'remaining', args: [mandateId] }),
    fillRates(client),
    recentActivity(client, block.number).catch(() => [] as ActivityView[]),
  ]);
  const missing = missingKeys();
  return {
    ...staticWorld(),
    block: block.number.toString(),
    chainTime: Number(block.timestamp),
    balance: balance.toString(),
    live: { active, budgetLeft: remaining[0].toString(), ordersLeft: Number(remaining[1]) },
    fillRates: fills,
    activity,
    planner: Boolean(process.env.VENICE_API_KEY),
    signer: { ready: missing.length === 0, missing },
    deliverySeconds: deliverySeconds(),
  };
}
