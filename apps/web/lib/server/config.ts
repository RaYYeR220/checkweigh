import 'server-only';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createPublicClient, http, type Address, type Hex, type PublicClient } from 'viem';
import { aevum, type Deployment } from '@checkweigh/sdk';
import committedDeployment from '../../../../deployments/aevum-testnet.json';
import committedFixture from '../../../../deployments/aevum-testnet.fixture.json';

/** The demo world written by scripts/bootstrap.ts: addresses and ids only, never keys. */
export interface Fixture {
  chainId: number;
  mode: string;
  deployment: string;
  suppliers: Record<string, { name: string; agentId: string; wallet: Address; onMandate: boolean; registerTx?: Hex }>;
  arbiter?: { name: string; agentId: string; wallet: Address };
  cafe: {
    name: string;
    account: Address;
    owner: Address;
    pqPublicKeyHash: Hex;
    agent: Address;
    permissionId: Hex;
    mandateId: Hex;
    mandate: Record<string, any>;
    setupUserOpTx: Hex;
    accountSetupTx?: Hex;
  };
}

export type FullDeployment = Deployment & {
  tUSD8: Address;
  agentIdentity: Address;
  entryPoint: Address;
  kernelFactory: Address;
  multicall3: Address;
  ecdsaSigner?: Address;
  deployer?: Address;
};

export interface World {
  rpcUrl: string;
  deployment: FullDeployment;
  fixture: Fixture;
  /** "live" on Aevum testnet, or a local fork used for development */
  mode: 'live' | 'local';
}

export const DEFAULT_RPC = 'https://rpc-test.qday.info';

/** The monorepo root, seen from apps/web (where next runs). */
export const repoRoot = () => path.resolve(process.cwd(), '..', '..');

/** A path from the environment: absolute, or relative to apps/web, then to the repository root. */
export function resolveFile(p: string): string {
  if (path.isAbsolute(p)) return p;
  for (const base of [process.cwd(), repoRoot()]) {
    const f = path.resolve(base, p);
    if (existsSync(f)) return f;
  }
  throw new Error(`file not found: ${p}`);
}

const readJson = <T>(p: string): T => JSON.parse(readFileSync(resolveFile(p), 'utf8')) as T;

let cached: World | undefined;

export function world(): World {
  if (cached) return cached;
  const rpcUrl = process.env.AEVUM_RPC_URL || DEFAULT_RPC;
  const deploymentPath = process.env.CHECKWEIGH_DEPLOYMENT;
  const fixturePath =
    process.env.CHECKWEIGH_FIXTURE || (deploymentPath ? deploymentPath.replace(/\.json$/, '.fixture.json') : undefined);
  const deployment = (deploymentPath ? readJson(deploymentPath) : committedDeployment) as FullDeployment;
  const fixture = (fixturePath ? readJson(fixturePath) : committedFixture) as Fixture;
  cached = { rpcUrl, deployment, fixture, mode: fixture.mode === 'live' ? 'live' : 'local' };
  return cached;
}

let client: PublicClient | undefined;

/** One read client per process; reads are batched through Multicall3. */
export function publicClient(): PublicClient {
  if (client) return client;
  const w = world();
  client = createPublicClient({
    chain: { ...aevum, id: w.deployment.chainId, rpcUrls: { default: { http: [w.rpcUrl] } } },
    transport: http(w.rpcUrl, { timeout: 20_000, retryCount: 2 }),
    batch: { multicall: true },
  }) as PublicClient;
  return client;
}

export const SERVER_KEYS = [
  'FACILITATOR_KEY',
  'AGENT_KEY',
  'MERCHANT_BEANS_KEY',
  'MERCHANT_MILK_KEY',
  'MERCHANT_CUPS_KEY',
  'MERCHANT_TRAP1_KEY',
] as const;

export const missingKeys = () => SERVER_KEYS.filter((k) => !process.env[k]);

export function requireKey(name: string): Hex {
  const v = process.env[name];
  if (!v) throw new MissingKeyError(name);
  return v as Hex;
}

export class MissingKeyError extends Error {
  constructor(readonly key: string) {
    super(`This server is not configured to sign: ${key} is not set.`);
  }
}

export const deliverySeconds = () => {
  const n = Number(process.env.DEMO_DELIVERY_SECONDS ?? 45);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 45;
};
