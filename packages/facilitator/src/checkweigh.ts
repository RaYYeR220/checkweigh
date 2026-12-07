import { Hono } from 'hono';
import { encodeFunctionData, parseEventLogs, type Hex } from 'viem';
import { checkweighOperatorAbi, goodsReceiptAbi, paymentInfoHash } from '@checkweigh/sdk';
import { execute, type Call } from './exec.js';
import { closedOf, deriveStatus, operatorClosed, paymentState, paymentView, receiptOf } from './reads.js';
import { isBytes32, isSignature, jsonSafe, paymentInfoFromJson } from './wire.js';
import type { Ctx } from './x402.js';

/**
 * Count-in, disputes and out-of-band close-out, relayed for the café's agent so it never needs gas.
 * Every call is checked on chain by the contract it targets; the relay only pays for it.
 */

const CLOSE_ACTIONS = ['settleOnReceipt', 'releaseUndelivered', 'claimAfterWindow'] as const;
type CloseAction = (typeof CLOSE_ACTIONS)[number];

const isUint = (v: unknown, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

async function statusOf(ctx: Ctx, pih: Hex) {
  const d = ctx.deployment;
  const [closed, escrow, receipt, isClosed] = await Promise.all([
    closedOf(ctx.client, d, pih),
    paymentState(ctx.client, d, pih),
    receiptOf(ctx.client, d, pih),
    operatorClosed(ctx.client, d, pih),
  ]);
  return deriveStatus({ presented: closed.exists, escrow, receipt, closed: isClosed });
}

const relay = (ctx: Ctx, call: Call) => ctx.relayer.exclusive(() => execute(ctx.relayer, [call]));

export function checkweighRoutes(ctx: Ctx) {
  const app = new Hono();
  const d = ctx.deployment;

  app.post('/receipt', async (c) => {
    const b = await c.req.json().catch(() => undefined);
    if (
      !b ||
      !isBytes32(b.paymentInfoHash) ||
      !Array.isArray(b.receivedQty) ||
      !b.receivedQty.every((q: unknown) => isUint(q, 0xffffffff)) ||
      !isUint(b.seq, 0xffff) ||
      !isSignature(b.signature)
    ) {
      return c.json({ success: false, errorReason: 'checkweigh_bad_request' }, 400);
    }
    const r = await relay(ctx, {
      target: d.goodsReceipt,
      callData: encodeFunctionData({
        abi: goodsReceiptAbi,
        functionName: 'record',
        args: [b.paymentInfoHash, b.receivedQty, b.seq, b.signature],
      }),
    });
    if (!r.ok) return c.json({ success: false, errorReason: r.reason, transaction: r.transaction }, 422);
    const ev = parseEventLogs({ abi: goodsReceiptAbi, eventName: 'ReceiptRecorded', logs: r.receipt.logs })[0];
    return c.json(
      jsonSafe({
        success: true,
        transaction: r.receipt.transactionHash,
        paymentInfoHash: b.paymentInfoHash as Hex,
        receipt: ev ? { value: ev.args.value, seq: ev.args.seq, complete: ev.args.complete } : undefined,
        status: await statusOf(ctx, b.paymentInfoHash),
      }),
    );
  });

  app.post('/dispute', async (c) => {
    const b = await c.req.json().catch(() => undefined);
    if (!b || !isBytes32(b.paymentInfoHash) || !isBytes32(b.reason) || !isSignature(b.signature)) {
      return c.json({ success: false, errorReason: 'checkweigh_bad_request' }, 400);
    }
    const r = await relay(ctx, {
      target: d.goodsReceipt,
      callData: encodeFunctionData({
        abi: goodsReceiptAbi,
        functionName: 'dispute',
        args: [b.paymentInfoHash, b.reason, b.signature],
      }),
    });
    if (!r.ok) return c.json({ success: false, errorReason: r.reason, transaction: r.transaction }, 422);
    return c.json({
      success: true,
      transaction: r.receipt.transactionHash,
      paymentInfoHash: b.paymentInfoHash as Hex,
      status: await statusOf(ctx, b.paymentInfoHash),
    });
  });

  app.post('/close', async (c) => {
    const b = await c.req.json().catch(() => undefined);
    let pi;
    try {
      pi = paymentInfoFromJson(b?.paymentInfo);
    } catch {
      return c.json({ success: false, errorReason: 'checkweigh_bad_request' }, 400);
    }
    if (!isBytes32(b.saltNonce) || !CLOSE_ACTIONS.includes(b.action)) {
      return c.json({ success: false, errorReason: 'checkweigh_bad_request' }, 400);
    }
    const action = b.action as CloseAction;
    const pih = paymentInfoHash(pi, d.authCaptureEscrow, ctx.chainId);
    const r = await relay(ctx, {
      target: d.checkweighOperator,
      callData: encodeFunctionData({
        abi: checkweighOperatorAbi,
        functionName: action,
        args: [pi, BigInt(b.saltNonce)],
      }),
    });
    if (!r.ok)
      return c.json({ success: false, errorReason: r.reason, transaction: r.transaction, paymentInfoHash: pih }, 422);
    const logs = parseEventLogs({ abi: checkweighOperatorAbi, logs: r.receipt.logs }).filter(
      (l) =>
        l.address.toLowerCase() === d.checkweighOperator.toLowerCase() &&
        'paymentInfoHash' in l.args &&
        l.args.paymentInfoHash === pih,
    );
    let captured = 0n;
    let fee = 0n;
    let released = 0n;
    let fillRate: number | undefined;
    for (const l of logs) {
      if (l.eventName === 'Captured') {
        captured += l.args.amount;
        fee += l.args.feeAmount;
      } else if (l.eventName === 'Released') {
        released += l.args.amount;
      } else if (l.eventName === 'Closed') {
        fillRate = l.args.fillRate;
      }
    }
    return c.json(
      jsonSafe({
        success: true,
        transaction: r.receipt.transactionHash,
        paymentInfoHash: pih,
        action,
        captured,
        released,
        fee,
        closed: fillRate !== undefined,
        fillRate,
        status: await statusOf(ctx, pih),
      }),
    );
  });

  app.get('/payment/:paymentInfoHash', async (c) => {
    const pih = c.req.param('paymentInfoHash');
    if (!isBytes32(pih)) return c.json({ errorReason: 'checkweigh_bad_request' }, 400);
    const view = await paymentView(ctx.client, d, pih);
    if (view.status === 'unknown') return c.json(jsonSafe(view), 404);
    return c.json(jsonSafe(view));
  });

  return app;
}
