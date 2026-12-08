import 'server-only';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from './config';

export interface RegimeResult {
  outcome: 'paid' | 'refused' | 'settled' | 'released';
  reason?: string;
  paid: string;
  value: string;
  unauthorized: string;
  txs: Record<string, string>;
  notes: string[];
}

export interface TrapResult {
  id: string;
  title: string;
  story: string;
  supplier: string;
  mutation: string;
  baseline: RegimeResult;
  checkweigh: RegimeResult;
}

export interface TrapPack {
  name: string;
  mode: 'live' | 'local';
  rpc: string;
  chainId: number;
  finishedAt: string;
  startBlock: string;
  endBlock: string;
  definition: string;
  deployment: Record<string, string | number>;
  cafe: { account: string; mandateId: string };
  setup: { setupUserOp?: string; vault?: string; vaultDeploy?: string };
  summary: {
    traps: number;
    baseline: { unauthorized: string; trapsWithLoss: number };
    checkweigh: { unauthorized: string; trapsWithLoss: number };
  };
  results: TrapResult[];
  /** which file was read */
  file: string;
}

/** The Merchant Trap Pack results: the live Aevum run when present, else the local-fork run. Read at build time. */
export function loadTrapPack(): TrapPack | undefined {
  for (const name of ['trap-pack-live.json', 'trap-pack-local.json']) {
    for (const base of [repoRoot(), process.cwd()]) {
      const file = path.join(base, 'eval', 'results', name);
      if (!existsSync(file)) continue;
      const data = JSON.parse(readFileSync(file, 'utf8')) as Omit<TrapPack, 'file'>;
      return { ...data, mode: data.mode === 'live' ? 'live' : 'local', file: `eval/results/${name}` };
    }
  }
  return undefined;
}

/** Totals computed from the per-trap numbers, never typed. */
export function trapTotals(p: TrapPack) {
  const sum = (k: 'baseline' | 'checkweigh', f: 'unauthorized' | 'paid') =>
    p.results.reduce((s, r) => s + BigInt(r[k][f]), 0n);
  const baselineLost = sum('baseline', 'unauthorized');
  const baselinePaid = sum('baseline', 'paid');
  const checkweighLost = sum('checkweigh', 'unauthorized');
  const checkweighPaid = sum('checkweigh', 'paid');
  const hit = (k: 'baseline' | 'checkweigh') => p.results.filter((r) => BigInt(r[k].unauthorized) > 0n).length;
  const maxLoss = p.results.reduce((m, r) => (BigInt(r.baseline.unauthorized) > m ? BigInt(r.baseline.unauthorized) : m), 0n);
  return {
    traps: p.results.length,
    baselineLost,
    baselinePaid,
    baselineHit: hit('baseline'),
    checkweighLost,
    checkweighPaid,
    checkweighHit: hit('checkweigh'),
    /** share of what the capped wallet spent that bought nothing the café agreed to, in whole percent */
    lostShare: baselinePaid > 0n ? Number((baselineLost * 1000n) / baselinePaid) / 10 : 0,
    maxLoss,
  };
}
