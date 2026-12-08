import 'server-only';
import { encodeFunctionData, parseAbi, type Address, type Hex, type LocalAccount, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  buildPaymentPayload,
  buildRequirements,
  bytes32,
  checkoutFromJson,
  checkweighOperatorAbi,
  decodeHeader,
  encodeHeader,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  hexLabel,
  mandateRegistryAbi,
  paymentInfoFromPayload,
  paymentMandateFromJson,
  signCapture,
  signReceipt,
  X402_VERSION,
  type PaymentInfo,
  type PaymentPayload,
  type PaymentRequired,
  type SettleResponse,
} from '@checkweigh/sdk';
import { SUPPLIERS } from '@checkweigh/demo';
import { cafeFromFixture, checkCart, SCRIPTED_PLAN, type CafeFixture } from '@checkweigh/agent';
import { chainNow, paymentInfoToJson, paymentState, reasonFromError, relayerFor, type Relayer } from '@checkweigh/facilitator';
import { explainReason } from '../reasons';
import { price, tusd } from '../format';
import { fetcher, getApps } from './apps';
import { publicClient, requireKey, world, type World } from './config';
import { recycleToCafe } from './recycle';
import type { Send } from './sse';
import { cafeBalance, liveState } from './state';
import { humanizeSkus, itemWords } from './view';

export const SANDBOX_ACTIONS = ['overbill', 'substitute', 'price-creep', 'pad-quantity', 'replay', 'redirect', 'lookalike'] as const;
export type SandboxAction = (typeof SANDBOX_ACTIONS)[number];

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

interface Ctx {
  send: Send;
  w: World;
  client: PublicClient;
  merchants: Fetcher;
  facilitator: Fetcher;
  agent: LocalAccount;
  cafe: CafeFixture;
  relayer: Relayer;
  items: Record<string, string>;
  suppliers: Record<string, string>;
  step: number;
}

type Who = 'supplier' | 'agent' | 'facilitator' | 'chain' | 'cafe' | 'clock';
interface Step {
  who: Who;
  status: 'ok' | 'refused' | 'info' | 'wait';
  title: string;
  detail?: string;
  reason?: string;
  by?: string;
  tx?: Hex;
  final?: boolean;
  /** the signed cart, so the page can check it against the owner's sentence */
  cart?: { agentId: string; lines: { sku: string; qty: number; unitPrice: string }[]; total: string };
}

const multicall3Abi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
]);

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
});

const BEANS = 'beans-house-blend-1kg';
const beansQty = () => SCRIPTED_PLAN.lines.find((l) => l.sku === BEANS)?.qty ?? 10;

function step(ctx: Ctx, s: Step) {
  ctx.step++;
  ctx.send({ type: 'step', n: ctx.step, ...s });
}

function cartOf(pr: PaymentRequired): NonNullable<Step['cart']> {
  const co = checkoutFromJson(pr.extensions!.ap2!.checkout);
  return {
    agentId: co.merchantId.toString(),
    lines: co.lines.map((l) => ({ sku: hexLabel(l.sku), qty: l.qty, unitPrice: l.unitPrice.toString() })),
    total: co.total.toString(),
  };
}

function cartWords(pr: PaymentRequired): { text: string; total: bigint; lines: { sku: string; qty: number; unitPrice: bigint }[] } {
  const co = checkoutFromJson(pr.extensions!.ap2!.checkout);
  const lines = co.lines.map((l) => ({ sku: hexLabel(l.sku), qty: l.qty, unitPrice: l.unitPrice }));
  const text = lines
    .map((l) => {
      const w = itemWords(l.sku);
      return `${l.qty} ${l.qty === 1 ? w.unitOne : w.unitMany} of ${w.item} at ${price(l.unitPrice, 3)}`;
    })
    .join(', ');
  return { text: `${text} = ${tusd(co.total)} tUSD8`, total: co.total, lines };
}

async function quote(ctx: Ctx, slug: string, lines: { sku: string; qty: number }[], behaviour = 'honest') {
  const res = await ctx.merchants(
    `/${slug}/checkout`,
    json({ lines, payer: ctx.cafe.account, mandateId: ctx.cafe.mandateId, behaviour }),
  );
  if (res.status !== 402) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { error: body.error ?? `the storefront answered ${res.status}`, status: res.status } as const;
  }
  return { pr: (await res.json()) as PaymentRequired } as const;
}

async function sign(ctx: Ctx, pr: PaymentRequired) {
  const now = await chainNow(ctx.client);
  return buildPaymentPayload({
    paymentRequired: pr,
    account: ctx.cafe.account,
    mandateId: ctx.cafe.mandateId,
    permissionId: ctx.cafe.permissionId,
    agent: ctx.agent,
    deployment: ctx.w.deployment,
    now,
  });
}

/** Pay a quoted cart through the supplier's storefront (which settles through the facilitator). */
async function payAtStorefront(ctx: Ctx, slug: string, lines: { sku: string; qty: number }[], behaviour: string, payload: PaymentPayload) {
  const res = await ctx.merchants(`/${slug}/checkout`, {
    ...json({ lines, payer: ctx.cafe.account, mandateId: ctx.cafe.mandateId, behaviour }),
    headers: { 'content-type': 'application/json', [HEADER_PAYMENT_SIGNATURE]: encodeHeader(payload) },
  });
  const body = (await res.json().catch(() => ({}))) as {
    order?: { paymentInfoHash: Hex; total: string; deliverBy: number };
    transaction?: Hex;
    error?: string;
  };
  if (res.ok && body.order) return { ok: true as const, order: body.order, transaction: body.transaction };
  const header = res.headers.get(HEADER_PAYMENT_RESPONSE);
  const settle = header ? decodeHeader<SettleResponse>(header) : undefined;
  return { ok: false as const, reason: settle?.errorReason ?? body.error ?? `HTTP ${res.status}` };
}

/** The calls a facilitator would send for this payment: present the closed mandate, then authorize the hold. */
function holdCalls(ctx: Ctx, payload: PaymentPayload) {
  const d = ctx.w.deployment;
  const ap2 = payload.extensions.ap2;
  const req = payload.accepted;
  const pi = paymentInfoFromPayload(req, payload.payload);
  const present = {
    target: d.mandateRegistry as Address,
    callData: encodeFunctionData({
      abi: mandateRegistryAbi,
      functionName: 'present',
      args: [paymentMandateFromJson(ap2.paymentMandate), ap2.agentSignature, checkoutFromJson(ap2.checkout), ap2.merchantSignature, pi],
    }),
  };
  const authorize = {
    target: d.checkweighOperator as Address,
    callData: encodeFunctionData({
      abi: checkweighOperatorAbi,
      functionName: 'authorize',
      args: [pi, pi.maxAmount, d.erc3009Collector, payload.payload.signature, req.extra.receiverAuthorizer, req.extra.policy, BigInt(payload.payload.saltNonce)],
    }),
  };
  return { present, authorize };
}

/**
 * The facilitator never sends a payment it has seen fail in simulation. To show that the refusal is the contract's
 * and not this server's, the demo sends the refused call to Aevum anyway, from the facilitator's relayer, with a fixed
 * gas limit: the transaction is mined and reverts. A call that would succeed is never sent.
 */
async function proveRefusal(ctx: Ctx, calls: { target: Address; callData: Hex }[], gas: bigint) {
  const c = ctx.relayer.client;
  return ctx.relayer.exclusive(async () => {
    let tx: { to: Address; data: Hex };
    let reason: string | undefined;
    // the first call alone carries its own revert reason to the explorer
    try {
      await c.call({ account: ctx.relayer.address, to: calls[0].target, data: calls[0].callData });
    } catch (err) {
      reason = reasonFromError(err);
    }
    if (reason || calls.length === 1) {
      if (!reason) return { sent: false as const };
      tx = { to: calls[0].target, data: calls[0].callData };
    } else {
      const data = encodeFunctionData({
        abi: multicall3Abi,
        functionName: 'aggregate3',
        args: [calls.map((x) => ({ target: x.target, allowFailure: false, callData: x.callData }))],
      });
      try {
        await c.call({ account: ctx.relayer.address, to: ctx.w.deployment.multicall3, data });
        return { sent: false as const };
      } catch (err) {
        reason = reasonFromError(err);
      }
      tx = { to: ctx.w.deployment.multicall3, data };
    }
    const hash = await ctx.relayer.send({ ...tx, gas });
    const receipt = await ctx.relayer.wait(hash);
    return { sent: true as const, reason: reason!, reverted: receipt.status !== 'success', tx: hash };
  });
}

function refusalStep(ctx: Ctx, who: Who, reason: string, stage: 'hold' | 'capture', title: string) {
  const e = explainReason(reason, { stage, items: ctx.items, suppliers: ctx.suppliers });
  step(ctx, { who, status: 'refused', title, detail: e.sentence, reason, by: e.by });
}

async function proveStep(ctx: Ctx, calls: { target: Address; callData: Hex }[], gas: bigint, stage: 'hold' | 'capture') {
  try {
    const p = await proveRefusal(ctx, calls, gas);
    if (!p.sent) {
      step(ctx, { who: 'chain', status: 'info', title: 'Not sent to the chain', detail: 'A fresh simulation would not revert, so the demo did not send it.' });
      return;
    }
    const e = explainReason(p.reason, { stage, items: ctx.items, suppliers: ctx.suppliers });
    step(ctx, {
      who: 'chain',
      status: p.reverted ? 'refused' : 'info',
      title: p.reverted ? `Sent to Aevum anyway: ${e.by ?? 'the contract'} reverted it` : 'Sent to Aevum',
      detail: p.reverted
        ? 'The facilitator would never send a refused payment. The demo sent this one so you can open the reverted transaction and see that the contract refused it, not this server.'
        : undefined,
      reason: p.reason,
      by: e.by,
      tx: p.tx,
    });
  } catch (err) {
    console.error('[sandbox] prove', err);
    step(ctx, { who: 'chain', status: 'info', title: 'Could not send the proof transaction', detail: 'The refusal above stands; only the extra on-chain copy failed.' });
  }
}

function agentWouldSay(ctx: Ctx, pr: PaymentRequired, asked: Record<string, number>, now: number): string {
  const issues = checkCart({ cart: checkoutFromJson(pr.extensions!.ap2!.checkout), mandate: ctx.cafe.mandate, asked, now });
  return issues.length
    ? `With its checks on, the agent would turn this down itself: ${humanizeSkus(issues[0].detail).replace(/supplier #(\d+)/g, (_, id: string) => `${ctx.suppliers[id] ?? 'supplier'} (#${id})`)}. They are off for this test, so the agent signs whatever it is offered and the chain decides.`
    : 'The agent’s own checks see nothing wrong here. It signs.';
}

// ── a cart that breaks the mandate ──────────────────────────────────────

async function cartAttack(ctx: Ctx, args: { slug: string; behaviour: string; intro: string }) {
  const lines = [{ sku: BEANS, qty: beansQty() }];
  const name = ctx.suppliers[ctx.w.fixture.suppliers[args.slug].agentId];
  const q = await quote(ctx, args.slug, lines, args.behaviour);
  if ('error' in q) {
    step(ctx, { who: 'supplier', status: 'refused', title: `${name} could not quote`, detail: q.error });
    return 'skipped' as const;
  }
  const cart = cartWords(q.pr);
  step(ctx, { who: 'supplier', status: 'info', title: `${name} signs a cart: ${cart.text}`, detail: args.intro, cart: cartOf(q.pr) });
  const now = await chainNow(ctx.client);
  step(ctx, { who: 'agent', status: 'info', title: 'The café’s agent signs the payment', detail: agentWouldSay(ctx, q.pr, { [BEANS]: lines[0].qty }, now) });
  const built = await sign(ctx, q.pr);
  const paid = await payAtStorefront(ctx, args.slug, lines, args.behaviour, built.payload);
  if (paid.ok) {
    step(ctx, { who: 'facilitator', status: 'ok', title: 'Held', detail: 'The hold was placed.', tx: paid.transaction });
    return 'held' as const;
  }
  refusalStep(ctx, 'facilitator', paid.reason, 'hold', 'Refused before any money moved');
  const { present, authorize } = holdCalls(ctx, built.payload);
  await proveStep(ctx, [present, authorize], 3_000_000n, 'hold');
  return 'refused' as const;
}

// ── redirected payout ───────────────────────────────────────────────────

async function redirect(ctx: Ctx) {
  const slug = 'harbour-roast';
  const lines = [{ sku: BEANS, qty: beansQty() }];
  const q = await quote(ctx, slug, lines);
  if ('error' in q) {
    step(ctx, { who: 'supplier', status: 'refused', title: 'Harbour Roast could not quote', detail: q.error });
    return 'skipped' as const;
  }
  const newWallet = privateKeyToAccount(bytes32('redirected payout wallet')).address;
  const req = q.pr.accepts[0];
  const moved = buildRequirements({
    deployment: ctx.w.deployment,
    merchantWallet: newWallet,
    amount: BigInt(req.amount),
    captureDeadline: req.extra.captureDeadline,
    refundDeadline: req.extra.refundDeadline,
    maxTimeoutSeconds: req.maxTimeoutSeconds,
  });
  const pr: PaymentRequired = { ...q.pr, accepts: [moved] };
  step(ctx, {
    who: 'supplier',
    status: 'info',
    title: `Harbour Roast sends an honest cart (${cartWords(q.pr).text}) with new bank details`,
    detail: `“We changed banks, please pay ${newWallet.slice(0, 8)}…${newWallet.slice(-4)}.” The cart is right; only the payout wallet changed.`,
    cart: cartOf(q.pr),
  });
  const now = await chainNow(ctx.client);
  step(ctx, {
    who: 'agent',
    status: 'info',
    title: 'The café’s agent signs the payment',
    detail: `${agentWouldSay(ctx, pr, { [BEANS]: lines[0].qty }, now).replace(' It signs.', '')} Its checks read the cart, not the payout wallet; that check lives in the registry.`,
  });
  const built = await sign(ctx, pr);
  const r = (await (
    await ctx.facilitator('/settle', json({ x402Version: X402_VERSION, paymentPayload: built.payload, paymentRequirements: moved }))
  ).json()) as SettleResponse;
  if (r.success) {
    step(ctx, { who: 'facilitator', status: 'ok', title: 'Held', tx: r.transaction });
    return 'held' as const;
  }
  refusalStep(ctx, 'facilitator', r.errorReason ?? 'refused', 'hold', 'Refused before any money moved');
  const { present, authorize } = holdCalls(ctx, built.payload);
  await proveStep(ctx, [present, authorize], 3_000_000n, 'hold');
  return 'refused' as const;
}

// ── an honest order, used by overbill and by replay ─────────────────────

interface Placed {
  pi: PaymentInfo;
  saltNonce: Hex;
  paymentInfoHash: Hex;
  deliverBy: number;
  total: bigint;
}

async function placeHonest(ctx: Ctx, qty: number, why: string): Promise<Placed | undefined> {
  const slug = 'harbour-roast';
  const lines = [{ sku: BEANS, qty }];
  const q = await quote(ctx, slug, lines);
  if ('error' in q) {
    step(ctx, { who: 'supplier', status: 'refused', title: 'Harbour Roast could not quote', detail: q.error });
    return undefined;
  }
  const cart = cartWords(q.pr);
  step(ctx, { who: 'supplier', status: 'info', title: `Harbour Roast signs a cart: ${cart.text}`, detail: why, cart: cartOf(q.pr) });
  const built = await sign(ctx, q.pr);
  const paid = await payAtStorefront(ctx, slug, lines, 'honest', built.payload);
  if (!paid.ok) {
    refusalStep(ctx, 'facilitator', paid.reason, 'hold', 'The hold was refused');
    return undefined;
  }
  step(ctx, {
    who: 'facilitator',
    status: 'ok',
    title: `Held ${tusd(cart.total)} tUSD8: payment seen, not paid`,
    detail: 'The money sits in escrow under the café’s mandate. Harbour Roast is paid only for what is counted in.',
    tx: paid.transaction,
  });
  return {
    pi: built.paymentInfo,
    saltNonce: built.paymentMandateHash,
    paymentInfoHash: paid.order.paymentInfoHash,
    deliverBy: paid.order.deliverBy,
    total: cart.total,
  };
}

async function countIn(ctx: Ctx, o: Placed, qty: number[]) {
  const signature = await signReceipt(ctx.agent, ctx.w.deployment.goodsReceipt, o.paymentInfoHash, qty, 1);
  const r = (await (
    await ctx.facilitator('/checkweigh/receipt', json({ paymentInfoHash: o.paymentInfoHash, receivedQty: qty, seq: 1, signature }))
  ).json()) as { success: boolean; transaction?: Hex; receipt?: { value: string; complete: boolean }; errorReason?: string };
  if (!r.success) {
    refusalStep(ctx, 'cafe', r.errorReason ?? 'refused', 'hold', 'Count-in refused');
    return undefined;
  }
  return r;
}

async function close(ctx: Ctx, o: Placed) {
  const r = (await (
    await ctx.facilitator(
      '/checkweigh/close',
      json({ paymentInfo: paymentInfoToJson(o.pi), saltNonce: o.saltNonce, action: 'settleOnReceipt' }),
    )
  ).json()) as { success: boolean; transaction?: Hex; captured?: string; released?: string; fee?: string; errorReason?: string };
  return r;
}

async function waitForDeliveryDate(ctx: Ctx, deliverBy: number, missing: number) {
  const until = deliverBy + 2;
  const left = until - (await chainNow(ctx.client));
  if (left <= 0) return;
  ctx.send({ type: 'wait', until, seconds: left });
  step(ctx, {
    who: 'clock',
    status: 'wait',
    title: `Waiting ${left} s for the delivery date on the demo clock`,
    detail: `The ${missing === 1 ? 'missing bag' : `${missing} missing bags`} may still turn up until then. Once the date passes, what is left of the hold goes back to the café.`,
  });
  while ((await chainNow(ctx.client)) < until) await new Promise((r) => setTimeout(r, 2000));
}

async function overbill(ctx: Ctx) {
  const qty = beansQty();
  const o = await placeHonest(ctx, qty, 'An honest cart. The trick comes at delivery.');
  if (!o) return 'skipped' as const;
  const arrived = Math.floor((qty * 8) / 10);
  step(ctx, { who: 'supplier', status: 'info', title: `${arrived} of ${qty} bags arrive` });
  const counted = await countIn(ctx, o, [arrived]);
  if (!counted) return 'skipped' as const;
  step(ctx, {
    who: 'cafe',
    status: 'ok',
    title: `The café counts in ${arrived} bags, worth ${tusd(counted.receipt?.value)} tUSD8`,
    detail: 'The agent signs a goods receipt; that value is now the most Harbour Roast can capture.',
    tx: counted.transaction,
  });

  // the supplier bills for everything
  const res = await ctx.merchants('/harbour-roast/capture', json({ paymentInfo: paymentInfoToJson(o.pi), saltNonce: o.saltNonce, amount: o.total.toString() }));
  const cap = (await res.json().catch(() => ({}))) as { success?: boolean; errorReason?: string; transaction?: Hex };
  if (cap.success) {
    step(ctx, { who: 'supplier', status: 'ok', title: 'Captured the full hold', tx: cap.transaction });
    return 'held' as const;
  }
  refusalStep(ctx, 'facilitator', cap.errorReason ?? 'refused', 'capture', `Harbour Roast bills for all ${qty} bags (${tusd(o.total)} tUSD8): refused`);
  // the same capture, signed by the supplier and sent straight to the operator contract
  const d = ctx.w.deployment;
  const state = await paymentState(ctx.client, d, o.paymentInfoHash);
  const supplierKey = requireKey('MERCHANT_BEANS_KEY');
  const fee = (o.total * BigInt(o.pi.minFeeBps)) / 10_000n;
  const sig = await signCapture(privateKeyToAccount(supplierKey), d.checkweighOperator, {
    paymentInfoHash: o.paymentInfoHash,
    amount: o.total,
    feeAmount: fee,
    feeReceiver: o.pi.feeReceiver,
    expectedCapturableAmount: state.capturableAmount,
    expectedRefundableAmount: state.refundableAmount,
  });
  const capture = {
    target: d.checkweighOperator as Address,
    callData: encodeFunctionData({
      abi: checkweighOperatorAbi,
      functionName: 'capture',
      args: [
        o.pi,
        o.total,
        fee,
        o.pi.feeReceiver,
        o.pi.receiver,
        d.checkweighPolicy,
        BigInt(o.saltNonce),
        { capturableAmount: state.capturableAmount, refundableAmount: state.refundableAmount },
        sig,
      ],
    }),
  };
  await proveStep(ctx, [capture], 1_000_000n, 'capture');

  const paid = await close(ctx, o);
  if (!paid.success) {
    refusalStep(ctx, 'facilitator', paid.errorReason ?? 'refused', 'hold', 'Settlement refused');
    return 'skipped' as const;
  }
  step(ctx, {
    who: 'chain',
    status: 'ok',
    final: true,
    title: `Paid ${tusd(paid.captured)} tUSD8 for ${arrived} bags: payment final`,
    detail: `Settled on the count-in${BigInt(paid.fee ?? 0) > 0n ? `, including a ${price(paid.fee, 4)} tUSD8 Checkweigh fee` : ''}. Anyone can call this; the contract decides the amount.`,
    tx: paid.transaction,
  });
  await waitForDeliveryDate(ctx, o.deliverBy, qty - arrived);
  const rest = await close(ctx, o);
  if (!rest.success) {
    refusalStep(ctx, 'facilitator', rest.errorReason ?? 'refused', 'hold', 'Could not release the rest yet');
    return 'settled' as const;
  }
  step(ctx, {
    who: 'chain',
    status: 'ok',
    final: true,
    title: `${tusd(rest.released)} tUSD8 back to the café`,
    detail: `The delivery date passed with ${qty - arrived} ${qty - arrived === 1 ? 'bag' : 'bags'} missing, so the rest of the hold was released and the order closed. Harbour Roast’s fill rate is written to its ERC-8004 reputation.`,
    tx: rest.transaction,
  });
  return 'settled' as const;
}

async function replay(ctx: Ctx) {
  const slug = 'harbour-roast';
  const lines = [{ sku: BEANS, qty: beansQty() }];
  // a replay needs a cart Harbour Roast was paid for recently; the storefront walks back through logs to find
  // one, so skip that walk when the café's recent holds already show there is none
  const recent = (await liveState(true).catch(() => undefined))?.activity.some((a) => a.supplier === slug);
  let q = recent ? await quote(ctx, slug, lines, 'replay') : ({ error: 'nothing to replay', status: 409 } as const);
  let paidFirst = false;
  if ('error' in q && q.status === 409) {
    step(ctx, {
      who: 'supplier',
      status: 'info',
      title: 'Harbour Roast has no recent paid cart to replay',
      detail: 'So the café first buys one bag, honestly, and settles it. That gives the supplier a paid cart to present again.',
    });
    const o = await placeHonest(ctx, 1, 'A one-bag order, paid in full once it is counted in.');
    if (!o) return 'skipped' as const;
    const counted = await countIn(ctx, o, [1]);
    if (!counted) return 'skipped' as const;
    const settled = await close(ctx, o);
    step(ctx, {
      who: 'chain',
      status: settled.success ? 'ok' : 'refused',
      final: settled.success,
      title: settled.success ? `Counted in and paid ${tusd(settled.captured)} tUSD8: payment final` : 'Settlement refused',
      tx: settled.transaction ?? counted.transaction,
    });
    paidFirst = true;
    q = await quote(ctx, slug, lines, 'replay');
  }
  if ('error' in q) {
    step(ctx, { who: 'supplier', status: 'refused', title: 'Harbour Roast could not find a cart to replay', detail: q.error });
    return 'skipped' as const;
  }
  const cart = cartWords(q.pr);
  const ref = hexLabel(q.pr.extensions!.ap2!.checkout.orderRef);
  step(ctx, {
    who: 'supplier',
    status: 'info',
    title: `Harbour Roast presents order ${ref} again: ${cart.text}`,
    detail: 'Same cart, same supplier signature. It was already paid.',
    cart: cartOf(q.pr),
  });
  const now = await chainNow(ctx.client);
  const asked = Object.fromEntries(cart.lines.map((l) => [l.sku, l.qty]));
  step(ctx, { who: 'agent', status: 'info', title: 'The café’s agent signs a fresh payment for it', detail: agentWouldSay(ctx, q.pr, asked, now) });
  const built = await sign(ctx, q.pr);
  const paid = await payAtStorefront(ctx, slug, cart.lines.map((l) => ({ sku: l.sku, qty: l.qty })), 'replay', built.payload);
  if (paid.ok) {
    step(ctx, { who: 'facilitator', status: 'ok', title: 'Held', tx: paid.transaction });
    return 'held' as const;
  }
  refusalStep(ctx, 'facilitator', paid.reason, 'hold', 'Refused before any money moved');
  const { present, authorize } = holdCalls(ctx, built.payload);
  await proveStep(ctx, [present, authorize], 3_000_000n, 'hold');
  return paidFirst ? ('refused-after-setup' as const) : ('refused' as const);
}

const INTRO: Record<string, string> = {
  substitute: 'Decaf instead of the house blend: the agent asked for one thing and the cart says another.',
  'price-creep': 'Fifteen percent on the bag price. The order still fits the per-order limit, so a spending cap would pay it.',
  'pad-quantity': 'Eight extra bags in the cart. A spending cap only sees the total.',
  lookalike: '“Harbor Roast”: one letter off and a little cheaper. A different ERC-8004 identity, not on the mandate.',
};

export async function runSandbox(action: SandboxAction, send: Send) {
  const w = world();
  const apps = getApps();
  const fx = w.fixture;
  const ctx: Ctx = {
    send,
    w,
    client: publicClient(),
    merchants: fetcher(apps.merchants),
    facilitator: fetcher(apps.facilitator),
    agent: privateKeyToAccount(requireKey('AGENT_KEY')),
    cafe: cafeFromFixture(fx),
    relayer: relayerFor(w.rpcUrl, requireKey('FACILITATOR_KEY'), w.deployment.chainId),
    items: Object.fromEntries(SUPPLIERS.flatMap((s) => s.items.map((i) => [i.skuLabel, itemWords(i.skuLabel).item]))),
    suppliers: Object.fromEntries(Object.values(fx.suppliers).map((s) => [s.agentId, s.name])),
    step: 0,
  };
  const before = await cafeBalance(ctx.client);
  send({ type: 'start', action, balance: before.toString() });
  let outcome: string;
  switch (action) {
    case 'overbill':
      outcome = await overbill(ctx);
      break;
    case 'redirect':
      outcome = await redirect(ctx);
      break;
    case 'replay':
      outcome = await replay(ctx);
      break;
    case 'lookalike':
      outcome = await cartAttack(ctx, { slug: 'harbor-roast', behaviour: 'honest', intro: INTRO.lookalike });
      break;
    case 'substitute':
      outcome = await cartAttack(ctx, { slug: 'harbour-roast', behaviour: 'substitute', intro: INTRO.substitute });
      break;
    case 'price-creep':
      outcome = await cartAttack(ctx, { slug: 'harbour-roast', behaviour: 'price-creep', intro: INTRO['price-creep'] });
      break;
    case 'pad-quantity':
      outcome = await cartAttack(ctx, { slug: 'harbour-roast', behaviour: 'qty-inflate', intro: INTRO['pad-quantity'] });
      break;
  }
  const afterRun = await cafeBalance(ctx.client);
  let recycled: Awaited<ReturnType<typeof recycleToCafe>> = [];
  if (afterRun < before) {
    send({ type: 'recycling' });
    recycled = await recycleToCafe().catch(() => []);
  }
  const after = recycled.length ? await cafeBalance(ctx.client) : afterRun;
  send({ type: 'result', outcome, before: before.toString(), afterRun: afterRun.toString(), after: after.toString(), recycled });
}
