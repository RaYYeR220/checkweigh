/**
 * One night of purchasing for the café: plan → quote → (check) → hold → delivery → count-in → settle.
 * Every step is an event, so a UI or an MCP client can show the run as it happens. The agent never moves money
 * itself: it signs a closed mandate and a hold authorization; contracts decide everything else.
 */
import {
  buildPaymentPayload,
  bytes32,
  checkoutFromJson,
  decodeHeader,
  encodeHeader,
  formatTusd8,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  orderKey,
  signDispute,
  signReceipt,
  type Checkout,
  type Deployment,
  type OpenMandate,
  type PaymentInfo,
  type PaymentRequired,
  type PaymentStore,
  type SettleResponse,
} from '@checkweigh/sdk';
import { SUPPLIERS, type Supplier } from '@checkweigh/demo';
import type { Address, Hex, LocalAccount, PublicClient } from 'viem';
import { planOrders, type CatalogEntry, type Plan } from './planner.js';
import { checkCart, describeMandate, type CartIssue } from './validate.js';

/** fetch against a mounted app: (path, init) → Response */
export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface RunDeps {
  merchants: Fetcher;
  facilitator: Fetcher;
  client: PublicClient;
  deployment: Deployment;
  cafe: { account: Address; mandateId: Hex; permissionId: Hex; mandate: OpenMandate };
  agent: LocalAccount;
  store: PaymentStore;
  venice?: { apiKey: string; model?: string };
}

export type Behaviour =
  | 'honest'
  | 'short-ship'
  | 'no-show'
  | 'substitute'
  | 'price-creep'
  | 'qty-inflate'
  | 'timeout-after-settle'
  | 'injected-upsell'
  | 'replay';

export interface NightOptions {
  stockNote: string;
  /** how each supplier behaves tonight (demo control) */
  behaviours?: Partial<Record<Supplier['slug'], Behaviour>>;
  /** extra carts the agent is offered, e.g. from the lookalike supplier */
  extraCarts?: { slug: Supplier['slug']; lines: { sku: string; qty: number }[]; behaviour?: Behaviour }[];
  /** false = a compromised agent that signs whatever it is offered (the contracts still decide) */
  agentChecks?: boolean;
  /** ask the language model for the plan (default true when a key is configured) */
  usePlanner?: boolean;
  /** cap on how long to wait for the delivery date before closing partial and missing deliveries */
  maxWaitSeconds?: number;
}

export type RunEvent =
  | { type: 'start'; at: number; account: Address; mandateId: Hex; limits: string }
  | { type: 'plan'; plan: Plan | { lines: { supplier: string; sku: string; qty: number; why: string }[]; notes: string; model: 'scripted' } }
  | { type: 'quote'; supplier: string; checkout: Checkout; amount: string }
  | { type: 'agent-refused'; supplier: string; issues: CartIssue[] }
  | { type: 'signed'; supplier: string; paymentMandateHash: Hex }
  | { type: 'held'; supplier: string; paymentInfoHash: Hex; transaction?: Hex; amount: string; deliverBy: number }
  | { type: 'chain-refused'; supplier: string; reason: string }
  | { type: 'retry'; supplier: string; note: string }
  | { type: 'delivery'; supplier: string; delivered: { sku: string; qty: number }[] }
  | { type: 'counted-in'; supplier: string; transaction: Hex; value: string; complete: boolean }
  | { type: 'disputed'; supplier: string; transaction: Hex }
  | { type: 'waiting'; until: number; seconds: number }
  | { type: 'settled'; supplier: string; action: string; transaction: Hex; captured: string; released: string; fee: string }
  | { type: 'error'; supplier?: string; message: string }
  | { type: 'done'; held: string; paid: string; returned: string; refused: number };

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
});

const piToJson = (pi: PaymentInfo) => ({
  ...pi,
  maxAmount: pi.maxAmount.toString(),
  salt: `0x${pi.salt.toString(16).padStart(64, '0')}` as Hex,
});

const chainNow = async (c: PublicClient) => Number((await c.getBlock()).timestamp);

/** The canonical overnight order when no language model is asked. */
export const SCRIPTED_PLAN = {
  model: 'scripted' as const,
  notes: 'Week of beans, oat milk for the weekend, a box of cups.',
  lines: [
    { supplier: 'harbour-roast', sku: 'beans-house-blend-1kg', qty: 10, why: 'two bags left, ~1.5 a day' },
    { supplier: 'kowloon-dairy', sku: 'oat-milk-barista-1l', qty: 24, why: 'six cartons left, weekend ahead' },
    { supplier: 'pak-shing-paper', sku: 'cups-12oz-sleeve50', qty: 10, why: 'cups for the week' },
  ],
};

interface Open {
  supplier: string;
  behaviour: Behaviour;
  paymentInfo: PaymentInfo;
  paymentInfoHash: Hex;
  saltNonce: Hex;
  amount: bigint;
  deliverBy: number;
  counted?: { value: bigint; complete: boolean };
  disputed?: boolean;
}

export async function* runNight(deps: RunDeps, opts: NightOptions): AsyncGenerator<RunEvent> {
  const { cafe, deployment: d } = deps;
  const names = Object.fromEntries(SUPPLIERS.map((s) => [s.slug, s.name]));
  const titles = Object.fromEntries(SUPPLIERS.flatMap((s) => s.items.map((i) => [i.skuLabel, i.title])));
  const idNames: Record<string, string> = {};
  const limits = describeMandate(cafe.mandate, idNames, titles);
  yield { type: 'start', at: await chainNow(deps.client), account: cafe.account, mandateId: cafe.mandateId, limits };

  // 1. catalogs and plan
  const catalog: CatalogEntry[] = [];
  for (const s of SUPPLIERS.filter((x) => x.onMandate)) {
    const behaviour = opts.behaviours?.[s.slug];
    const res = await deps.merchants(`/${s.slug}/catalog${behaviour ? `?behaviour=${behaviour}` : ''}`);
    if (!res.ok) continue;
    const body = (await res.json()) as { items: { skuLabel: string; title: string; unit: string; unitPrice: string; description?: string }[] };
    for (const i of body.items) {
      catalog.push({ supplier: s.slug, supplierName: s.name, sku: i.skuLabel, title: i.title, unit: i.unit, unitPrice: BigInt(i.unitPrice), description: i.description });
    }
  }
  let plan: Plan | typeof SCRIPTED_PLAN = SCRIPTED_PLAN;
  if ((opts.usePlanner ?? Boolean(deps.venice)) && deps.venice) {
    try {
      plan = await planOrders(opts.stockNote, catalog, limits, deps.venice);
    } catch (e) {
      yield { type: 'error', message: `planner unavailable, using the standing order: ${(e as Error).message}` };
    }
  }
  yield { type: 'plan', plan };

  // 2. quote, check, hold
  const bySupplier = new Map<string, { sku: string; qty: number }[]>();
  for (const l of plan.lines) bySupplier.set(l.supplier, [...(bySupplier.get(l.supplier) ?? []), { sku: l.sku, qty: l.qty }]);
  const orders = [
    ...[...bySupplier].map(([slug, lines]) => ({ slug, lines, behaviour: opts.behaviours?.[slug as Supplier['slug']] ?? 'honest' })),
    ...(opts.extraCarts ?? []).map((x) => ({ slug: x.slug, lines: x.lines, behaviour: x.behaviour ?? 'honest' })),
  ];
  const open: Open[] = [];
  let refused = 0;
  for (const o of orders) {
    const now = await chainNow(deps.client);
    const orderRef = `NIGHT-${o.slug.slice(0, 4).toUpperCase()}-${now}`;
    const quote = await deps.merchants(
      `/${o.slug}/checkout`,
      json({ lines: o.lines, payer: cafe.account, mandateId: cafe.mandateId, orderRef, behaviour: o.behaviour }),
    );
    if (quote.status !== 402) {
      yield { type: 'error', supplier: o.slug, message: `no quote (${quote.status})` };
      continue;
    }
    const pr = (await quote.json()) as PaymentRequired;
    const checkout = checkoutFromJson(pr.extensions!.ap2!.checkout);
    yield { type: 'quote', supplier: o.slug, checkout, amount: checkout.total.toString() };

    const asked = Object.fromEntries(o.lines.map((l) => [l.sku, l.qty]));
    const issues = checkCart({ cart: checkout, mandate: cafe.mandate, asked, now });
    if (issues.length && opts.agentChecks !== false) {
      refused++;
      yield { type: 'agent-refused', supplier: o.slug, issues };
      continue;
    }

    const key = orderKey(checkout.merchantId, checkout.orderRef);
    const known = await deps.store.get(key);
    const built = known
      ? undefined
      : await buildPaymentPayload({
          paymentRequired: pr,
          account: cafe.account,
          mandateId: cafe.mandateId,
          permissionId: cafe.permissionId,
          agent: deps.agent,
          deployment: d,
          now,
        });
    const header = known?.payloadHeader ?? encodeHeader(built!.payload);
    if (built) {
      await deps.store.put({
        orderKey: key,
        paymentMandateHash: built.paymentMandateHash,
        paymentInfoHash: '0x',
        payloadHeader: header,
        state: 'signed',
        updatedAt: now,
      });
      yield { type: 'signed', supplier: o.slug, paymentMandateHash: built.paymentMandateHash };
    }

    // send; on a timeout resend the SAME payload — never sign a second payment for one order
    let res: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await deps.merchants(`/${o.slug}/checkout`, {
        ...json({ lines: o.lines, payer: cafe.account, mandateId: cafe.mandateId, orderRef, behaviour: o.behaviour }),
        headers: { 'content-type': 'application/json', [HEADER_PAYMENT_SIGNATURE]: header },
      });
      if (res.status !== 504 && res.status !== 503) break;
      yield { type: 'retry', supplier: o.slug, note: 'no answer from the supplier; resending the same signed payment' };
    }
    const body = (await res!.json().catch(() => ({}))) as {
      order?: { paymentInfoHash: Hex; total: string; deliverBy: number };
      transaction?: Hex;
      errorReason?: string;
      error?: string;
    };
    if (!res!.ok || !body.order) {
      const settle = res!.headers.get(HEADER_PAYMENT_RESPONSE);
      const reason = body.errorReason ?? (settle ? decodeHeader<SettleResponse>(settle).errorReason : undefined) ?? body.error ?? `HTTP ${res!.status}`;
      refused++;
      yield { type: 'chain-refused', supplier: o.slug, reason };
      continue;
    }
    const pi = built?.paymentInfo;
    if (!pi) {
      yield { type: 'error', supplier: o.slug, message: 'resent an earlier payment; skipping count-in for it in this run' };
      continue;
    }
    await deps.store.put({ ...(await deps.store.get(key))!, paymentInfoHash: body.order.paymentInfoHash, state: 'held', updatedAt: now });
    yield {
      type: 'held',
      supplier: o.slug,
      paymentInfoHash: body.order.paymentInfoHash,
      transaction: body.transaction,
      amount: body.order.total,
      deliverBy: body.order.deliverBy,
    };
    open.push({
      supplier: o.slug,
      behaviour: o.behaviour as Behaviour,
      paymentInfo: pi,
      paymentInfoHash: body.order.paymentInfoHash,
      saltNonce: built!.paymentMandateHash,
      amount: BigInt(body.order.total),
      deliverBy: body.order.deliverBy,
    });
  }

  // 3. deliveries and count-in
  for (const o of open) {
    const res = await deps.merchants(`/${o.supplier}/deliver`, json({ paymentInfoHash: o.paymentInfoHash, behaviour: o.behaviour }));
    const { delivered } = (await res.json()) as { delivered: { sku: string; qty: number }[] };
    yield { type: 'delivery', supplier: o.supplier, delivered };
    const qty = delivered.map((x) => x.qty);
    if (qty.some((q) => q > 0)) {
      const signature = await signReceipt(deps.agent, d.goodsReceipt, o.paymentInfoHash, qty, 1);
      const r = await deps.facilitator('/checkweigh/receipt', json({ paymentInfoHash: o.paymentInfoHash, receivedQty: qty, seq: 1, signature }));
      const b = (await r.json()) as { success: boolean; transaction: Hex; receipt?: { value: string; complete: boolean }; errorReason?: string };
      if (!b.success) {
        yield { type: 'error', supplier: o.supplier, message: `count-in refused: ${b.errorReason}` };
        continue;
      }
      o.counted = { value: BigInt(b.receipt?.value ?? 0), complete: Boolean(b.receipt?.complete) };
      yield { type: 'counted-in', supplier: o.supplier, transaction: b.transaction, value: b.receipt?.value ?? '0', complete: o.counted.complete };
    } else {
      const reason = bytes32('nothing arrived');
      const signature = await signDispute(deps.agent, d.goodsReceipt, o.paymentInfoHash, reason);
      const r = await deps.facilitator('/checkweigh/dispute', json({ paymentInfoHash: o.paymentInfoHash, reason, signature }));
      const b = (await r.json()) as { success: boolean; transaction: Hex; errorReason?: string };
      if (!b.success) {
        yield { type: 'error', supplier: o.supplier, message: `dispute refused: ${b.errorReason}` };
        continue;
      }
      o.disputed = true;
      yield { type: 'disputed', supplier: o.supplier, transaction: b.transaction };
    }
  }

  // 4. settle: complete deliveries now; short or missing ones once the delivery date has passed
  const close = async function* (o: Open, action: 'settleOnReceipt' | 'releaseUndelivered') {
    const r = await deps.facilitator('/checkweigh/close', json({ paymentInfo: piToJson(o.paymentInfo), saltNonce: o.saltNonce, action }));
    const b = (await r.json()) as { success: boolean; transaction: Hex; captured?: string; released?: string; fee?: string; errorReason?: string };
    if (!b.success) {
      yield { type: 'error', supplier: o.supplier, message: `${action} refused: ${b.errorReason}` } as RunEvent;
      return;
    }
    yield { type: 'settled', supplier: o.supplier, action, transaction: b.transaction, captured: b.captured ?? '0', released: b.released ?? '0', fee: b.fee ?? '0' } as RunEvent;
  };
  const results: RunEvent[] = [];
  for (const o of open.filter((x) => x.counted?.complete)) for await (const e of close(o, 'settleOnReceipt')) { results.push(e); yield e; }
  const later = open.filter((x) => !x.counted?.complete && (x.counted || x.disputed));
  if (later.length) {
    // a dispute under a mandate that names an arbiter stays open for the arbiter until the acceptance window ends
    const { arbiterId, acceptanceWindow } = deps.cafe.mandate;
    const closesAt = (x: Open) => x.deliverBy + (x.disputed && arbiterId !== 0n ? acceptanceWindow : 0);
    const until = Math.max(...later.map(closesAt)) + 2;
    const wait = until - (await chainNow(deps.client));
    if (wait > (opts.maxWaitSeconds ?? 300)) {
      yield { type: 'error', message: `delivery date is ${wait}s away; closing later` };
    } else {
      if (wait > 0) {
        yield { type: 'waiting', until, seconds: wait };
        while ((await chainNow(deps.client)) < until) await new Promise((r) => setTimeout(r, 2000));
      }
      for (const o of later) {
        for await (const e of close(o, o.counted ? 'settleOnReceipt' : 'releaseUndelivered')) { results.push(e); yield e; }
      }
    }
  }

  const held = open.reduce((s, o) => s + o.amount, 0n);
  const paid = results.reduce((s, e) => s + (e.type === 'settled' ? BigInt(e.captured) : 0n), 0n);
  yield { type: 'done', held: formatTusd8(held, 3), paid: formatTusd8(paid, 3), returned: formatTusd8(held - paid, 3), refused };
}
