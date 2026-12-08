import 'server-only';
import { openCheckoutMandate, openPaymentMandate } from '@checkweigh/sdk';
import { SUPPLIERS } from '@checkweigh/demo';
import { cafeFromFixture, SCRIPTED_PLAN } from '@checkweigh/agent';
import { hexLabel } from '../format';
import { EXPLORER } from '../site';
import type { CartLineView, CartView, ContractView, MandateView, StaticWorld, SupplierView } from '../types';
import { world } from './config';

/** Words for each catalog item in the owner's sentence. */
const ITEM_WORDS: Record<string, string> = {
  'beans-house-blend-1kg': 'house beans',
  'beans-decaf-1kg': 'decaf beans',
  'oat-milk-barista-1l': 'oat milk',
  'cups-12oz-sleeve50': '12 oz cups',
};

/** Each catalog item at its first (on-mandate) supplier: the lookalike sells the same sku under another identity. */
const CATALOG = new Map<string, (typeof SUPPLIERS)[number]['items'][number] & { supplier: string }>();
for (const s of SUPPLIERS) for (const i of s.items) if (!CATALOG.has(i.skuLabel)) CATALOG.set(i.skuLabel, { ...i, supplier: s.slug });

export function itemWords(skuLabel: string) {
  const c = CATALOG.get(skuLabel);
  const unit = c?.unit ?? 'unit';
  return { item: ITEM_WORDS[skuLabel] ?? c?.title ?? skuLabel, unitOne: unit, unitMany: `${unit}s` };
}

/** Replace sku labels in a message with the words the owner uses ("beans-decaf-1kg" → "decaf beans"). */
export function humanizeSkus(text: string): string {
  let out = text;
  for (const label of [...CATALOG.keys()].sort((a, b) => b.length - a.length)) out = out.split(label).join(itemWords(label).item);
  return out;
}

/** Supplier order in the demo world, used to order the sentence and lists. */
const SUPPLIER_ORDER: string[] = SUPPLIERS.map((s) => s.slug);

export function suppliers(): SupplierView[] {
  const { fixture } = world();
  return SUPPLIERS.filter((s) => fixture.suppliers[s.slug]).map((s) => {
    const f = fixture.suppliers[s.slug];
    return {
      slug: s.slug,
      name: f.name,
      agentId: f.agentId,
      wallet: f.wallet,
      onMandate: f.onMandate,
      registerTx: f.registerTx,
      description: s.description,
    };
  });
}

export function mandateView(): MandateView {
  const { fixture } = world();
  const m = fixture.cafe.mandate;
  const all = suppliers();
  const payees = (m.payees as string[])
    .map((id) => all.find((s) => s.agentId === id))
    .filter((s): s is SupplierView => Boolean(s));
  const rank = (skuLabel: string) => {
    const owner = CATALOG.get(skuLabel)?.supplier;
    return owner ? SUPPLIER_ORDER.indexOf(owner) : 99;
  };
  const lines = (m.lines as { sku: string; maxQty: number; maxUnitPrice: string }[])
    .map((l) => {
      const sku = hexLabel(l.sku);
      return { sku, skuHex: l.sku, ...itemWords(sku), maxQty: l.maxQty, maxUnitPrice: String(l.maxUnitPrice) };
    })
    .sort((a, b) => rank(a.sku) - rank(b.sku));
  return {
    id: fixture.cafe.mandateId,
    account: fixture.cafe.account,
    agent: fixture.cafe.agent,
    payees,
    lines,
    maxPerOrder: String(m.maxPerOrder),
    budget: String(m.budget),
    period: Number(m.period),
    maxOrders: Number(m.maxOrdersPerPeriod),
    notBefore: Number(m.notBefore),
    expiresAt: Number(m.expiresAt),
    days: Math.round((Number(m.expiresAt) - Number(m.notBefore)) / 86_400),
    acceptanceWindow: Number(m.acceptanceWindow),
  };
}

function cartLine(skuLabel: string, qty: number, unitPrice?: bigint): CartLineView {
  const c = CATALOG.get(skuLabel);
  return { sku: skuLabel, ...itemWords(skuLabel), qty, unitPrice: String(unitPrice ?? c?.unitPrice ?? 0n) };
}

function cart(key: string, supplier: string, lines: CartLineView[], extra: Partial<CartView> = {}): CartView {
  const { fixture } = world();
  const f = fixture.suppliers[supplier];
  const total = lines.reduce((s, l) => s + BigInt(l.qty) * BigInt(l.unitPrice), 0n);
  return { key, supplier, supplierName: f?.name ?? supplier, agentId: f?.agentId ?? '', lines, total: total.toString(), ...extra };
}

/**
 * Tonight's carts for the landing illustration: the agent's standing order at catalog prices, then the two
 * attempts the mandate exists for (a lookalike supplier and a substituted item). Prices come from the demo catalog.
 */
export function heroNight(): CartView[] {
  const times = ['01:12', '01:13', '01:15'];
  const standing = SCRIPTED_PLAN.lines.map((l, i) => cart(`n${i}`, l.supplier, [cartLine(l.sku, l.qty)], { time: times[i] }));
  const beans = SCRIPTED_PLAN.lines.find((l) => l.sku === 'beans-house-blend-1kg');
  const qty = beans?.qty ?? 10;
  const lookalike = SUPPLIERS.find((s) => s.slug === 'harbor-roast');
  const attempts: CartView[] = [];
  if (lookalike) {
    attempts.push(
      cart('n3', 'harbor-roast', [cartLine('beans-house-blend-1kg', qty, lookalike.items[0].unitPrice)], {
        time: '02:40',
        note: 'lookalike',
      }),
    );
  }
  attempts.push(cart('n4', 'harbour-roast', [cartLine('beans-decaf-1kg', qty)], { time: '03:05', note: 'substitute' }));
  return [...standing, ...attempts];
}

const CONTRACTS: { key: string; name: string; role: string; ours: boolean }[] = [
  { key: 'mandateRegistry', name: 'MandateRegistry', role: 'Stores the owner’s AP2 mandate and checks every signed cart against it', ours: true },
  { key: 'checkweighOperator', name: 'CheckweighOperator', role: 'x402 auth-capture operator: places holds, captures, settles on receipt', ours: true },
  { key: 'checkweighPolicy', name: 'CheckweighPolicy', role: 'Budget and order count per period; a capture never exceeds what was counted in', ours: true },
  { key: 'goodsReceipt', name: 'GoodsReceipt', role: 'Count-in and disputes, signed by the café’s agent', ours: true },
  { key: 'authCaptureEscrow', name: 'AuthCaptureEscrow', role: 'Holds tUSD8 until it is captured or released', ours: true },
  { key: 'erc3009Collector', name: 'ERC3009PaymentCollector', role: 'Funds a hold from the agent’s EIP-3009 authorization', ours: true },
  { key: 'mandatePolicy', name: 'MandatePolicy', role: 'Binds the agent’s session key to the mandate inside the café’s account', ours: true },
  { key: 'hybridValidator', name: 'HybridValidator', role: 'Owner operations need both an ECDSA and an ML-DSA-65 signature', ours: true },
  { key: 'mldsa65Verifier', name: 'MLDSA65Verifier', role: 'Verifies ML-DSA-65 (FIPS 204) signatures on-chain', ours: true },
  { key: 'reputationRegistry', name: 'ReputationRegistry', role: 'ERC-8004 reputation: a fill-rate entry for every settled order', ours: true },
  { key: 'tUSD8', name: 'tUSD8', role: 'Testnet stablecoin the café pays in', ours: false },
  { key: 'agentIdentity', name: 'AgentIdentity', role: 'ERC-8004 identities of the suppliers and the arbiter', ours: false },
  { key: 'entryPoint', name: 'EntryPoint v0.7', role: 'Runs the owner’s hybrid-signed user operations', ours: false },
  { key: 'kernelFactory', name: 'Kernel factory', role: 'Deploys the café’s smart account', ours: false },
];

export function contracts(): ContractView[] {
  const d = world().deployment as unknown as Record<string, string>;
  return CONTRACTS.filter((c) => typeof d[c.key] === 'string').map((c) => ({ ...c, address: d[c.key] }));
}

export function staticWorld(): StaticWorld {
  const w = world();
  const cafe = cafeFromFixture(w.fixture);
  const names = Object.fromEntries(suppliers().map((s) => [s.agentId, s.name]));
  const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));
  return {
    mode: w.mode,
    chainId: w.deployment.chainId,
    explorer: EXPLORER,
    cafe: {
      name: w.fixture.cafe.name,
      account: w.fixture.cafe.account,
      owner: w.fixture.cafe.owner,
      agent: w.fixture.cafe.agent,
      pqPublicKeyHash: w.fixture.cafe.pqPublicKeyHash,
      permissionId: w.fixture.cafe.permissionId,
      setupUserOpTx: w.fixture.cafe.setupUserOpTx,
    },
    mandate: mandateView(),
    suppliers: suppliers(),
    contracts: contracts(),
    hybridValidator: w.deployment.hybridValidator,
    mandateRegistry: w.deployment.mandateRegistry,
    ap2: { checkout: json(openCheckoutMandate(cafe.mandate, names)), payment: json(openPaymentMandate(cafe.mandate)) },
  };
}
