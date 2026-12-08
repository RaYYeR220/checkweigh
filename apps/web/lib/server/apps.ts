import 'server-only';
import { Hono } from 'hono';
import type { Hex } from 'viem';
import { SUPPLIERS } from '@checkweigh/demo';
import { createBundler, createFacilitator, localFacilitator } from '@checkweigh/facilitator';
import { createMerchants, type MerchantsFixture } from '@checkweigh/merchants';
import { deliverySeconds, requireKey, world } from './config';

/**
 * The three server apps of scripts/serve.ts, built once per process: the x402 facilitator, the owner-operation
 * bundler and the supplier storefronts (which settle through the facilitator in-process).
 */
export interface Apps {
  facilitator: Hono;
  bundler: Hono;
  merchants: Hono;
}

let apps: Apps | undefined;

export function getApps(): Apps {
  if (apps) return apps;
  const w = world();
  const relayerKey = requireKey('FACILITATOR_KEY');
  const merchantKeys = Object.fromEntries(
    SUPPLIERS.filter((s) => process.env[s.keyEnv]).map((s) => [s.slug, process.env[s.keyEnv] as Hex]),
  );
  const facilitator = createFacilitator({ rpcUrl: w.rpcUrl, deployment: w.deployment, relayerKey });
  const bundler = createBundler({ rpcUrl: w.rpcUrl, relayerKey, chainId: w.deployment.chainId });
  const merchants = createMerchants({
    rpcUrl: w.rpcUrl,
    deployment: w.deployment,
    fixture: w.fixture as unknown as MerchantsFixture,
    merchantKeys,
    settle: localFacilitator(facilitator).settle,
    deliveryLeadSeconds: deliverySeconds(),
  });
  apps = { facilitator, bundler, merchants };
  return apps;
}

const mounted = new Map<string, Hono>();

/** An app mounted under its public base path, e.g. /api/facilitator/supported → facilitator /supported. */
export function mountedApp(base: '/api/facilitator' | '/api/bundler' | '/api/merchants'): Hono {
  const hit = mounted.get(base);
  if (hit) return hit;
  const a = getApps();
  const app = base === '/api/facilitator' ? a.facilitator : base === '/api/bundler' ? a.bundler : a.merchants;
  const outer = new Hono({ strict: false }).route(base, app);
  mounted.set(base, outer);
  return outer;
}

/** fetch against an in-process app: (path, init) → Response */
export const fetcher =
  (app: Hono) =>
  async (path: string, init?: RequestInit): Promise<Response> =>
    app.request(path, init);
