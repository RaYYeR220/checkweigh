import { Hono } from 'hono';
import type { Hex } from 'viem';
import type { Deployment } from '@checkweigh/sdk';
import { checkweighRoutes } from './checkweigh.js';
import { relayerFor } from './relayer.js';
import { jsonSafe, type FacilitatorRequest } from './wire.js';
import { settle, verify, type Ctx } from './x402.js';

export interface FacilitatorOptions {
  rpcUrl: string;
  deployment: Deployment;
  /** the key the facilitator submits every transaction from (pays gas, never holds or moves customer value) */
  relayerKey: Hex;
}

/**
 * x402 v2 facilitator for `auth-capture` on QDay Aevum, operatorType "policy": the CheckweighOperator contract
 * gates the escrow, CheckweighPolicy decides what may happen, and an AP2 mandate check runs in the same
 * transaction as the hold. Routes are relative to wherever the app is mounted:
 *
 *   GET  /supported
 *   POST /verify                      { x402Version, paymentPayload, paymentRequirements }
 *   POST /settle                      same body; collect, or payload.type capture | void
 *   POST /checkweigh/receipt          count-in (agent-signed goods receipt)
 *   POST /checkweigh/dispute          dispute a delivery (agent-signed)
 *   POST /checkweigh/close            settleOnReceipt | releaseUndelivered | claimAfterWindow
 *   GET  /checkweigh/payment/:hash    where a hold stands, read from chain
 *
 * Stateless: everything it answers is read from the chain.
 */
export function createFacilitator(opts: FacilitatorOptions): Hono {
  const d = opts.deployment;
  const relayer = relayerFor(opts.rpcUrl, opts.relayerKey, d.chainId);
  const ctx: Ctx = {
    deployment: d,
    chainId: d.chainId,
    network: `eip155:${d.chainId}`,
    relayer,
    client: relayer.client,
  };

  const app = new Hono({ strict: false });

  app.get('/supported', (c) =>
    c.json({
      kinds: [
        {
          x402Version: 2,
          scheme: 'auth-capture',
          network: ctx.network,
          extra: {
            authCaptureEscrow: d.authCaptureEscrow,
            erc3009Collector: d.erc3009Collector,
            operators: [{ address: d.checkweighOperator, operatorType: 'policy', policy: d.checkweighPolicy }],
          },
        },
      ],
      extensions: ['ap2'],
      signers: { 'eip155:*': [relayer.address] },
    }),
  );

  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    (await c.req.json().catch(() => undefined)) as FacilitatorRequest | undefined;

  app.post('/verify', async (c) => {
    const b = await body(c);
    if (!b) return c.json({ isValid: false, invalidReason: 'invalid_auth_capture_evm_payload_format' }, 400);
    return c.json(jsonSafe(await verify(ctx, b)));
  });

  app.post('/settle', async (c) => {
    const b = await body(c);
    if (!b) {
      return c.json(
        { success: false, network: ctx.network, errorReason: 'invalid_auth_capture_evm_payload_format' },
        400,
      );
    }
    return c.json(jsonSafe(await settle(ctx, b)));
  });

  app.route('/checkweigh', checkweighRoutes(ctx));

  app.onError((err, c) => {
    console.error('[facilitator]', err);
    return c.json({ success: false, errorReason: 'checkweigh_internal_error', message: err.message }, 500);
  });

  return app;
}
