/**
 * The Checkweigh server side in one local process: facilitator, owner-operation bundler and supplier storefronts.
 *
 *   RPC_URL=http://127.0.0.1:8547 DEPLOYMENT=deployments/local.json PORT=8787 pnpm serve
 *
 *   /api/facilitator/*     x402 facilitator (supported, verify, settle) + /checkweigh/* count-in and close-out
 *   /api/bundler           ERC-4337 v0.7 JSON-RPC for hybrid-signed owner operations
 *   /api/merchants/*       supplier storefronts (the paths bootstrap registers in each ERC-8004 identity)
 *
 * Keys come from the environment only: FACILITATOR_KEY (relayer) and each supplier's MERCHANT_*_KEY.
 * Reads <deployment>.fixture.json, written by `pnpm bootstrap`.
 */
import { readFileSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type { Hex } from 'viem';
import type { Deployment } from '@checkweigh/sdk';
import { SUPPLIERS } from '@checkweigh/demo';
import { createBundler, createFacilitator, localFacilitator } from '@checkweigh/facilitator';
import { createMerchants, type MerchantsFixture } from '@checkweigh/merchants';

const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8547';
const DEPLOYMENT = process.env.DEPLOYMENT ?? 'deployments/local.json';
const PORT = Number(process.env.PORT ?? 8787);
const relayerKey = process.env.FACILITATOR_KEY as Hex | undefined;
if (!relayerKey) throw new Error('missing env FACILITATOR_KEY');

const deployment = JSON.parse(readFileSync(DEPLOYMENT, 'utf8')) as Deployment;
const fixture = JSON.parse(readFileSync(DEPLOYMENT.replace(/\.json$/, '.fixture.json'), 'utf8')) as MerchantsFixture;
const merchantKeys = Object.fromEntries(
  SUPPLIERS.filter((s) => process.env[s.keyEnv]).map((s) => [s.slug, process.env[s.keyEnv] as Hex]),
);

const facilitator = createFacilitator({ rpcUrl: RPC_URL, deployment, relayerKey });
const app = new Hono();
app.route('/api/facilitator', facilitator);
app.route('/api/bundler', createBundler({ rpcUrl: RPC_URL, relayerKey, chainId: deployment.chainId }));
app.route(
  '/api/merchants',
  createMerchants({
    rpcUrl: RPC_URL,
    deployment,
    fixture,
    merchantKeys,
    settle: localFacilitator(facilitator).settle,
    deliveryLeadSeconds: process.env.DEMO_DELIVERY_SECONDS ? Number(process.env.DEMO_DELIVERY_SECONDS) : undefined,
  }),
);
app.get('/', (c) => c.json({ facilitator: '/api/facilitator', bundler: '/api/bundler', merchants: '/api/merchants' }));

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`checkweigh on http://localhost:${info.port} · rpc ${RPC_URL} · ${DEPLOYMENT}`);
  console.log(`suppliers with keys: ${Object.keys(merchantKeys).join(', ') || 'none'}`);
});
