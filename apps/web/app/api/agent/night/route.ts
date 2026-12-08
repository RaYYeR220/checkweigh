import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { MemoryPaymentStore } from '@checkweigh/sdk';
import { cafeFromFixture, runNight, SCRIPTED_PLAN, type Behaviour, type NightOptions, type RunEvent } from '@checkweigh/agent';
import { fetcher, getApps } from '@/lib/server/apps';
import { deliverySeconds, missingKeys, publicClient, requireKey, world } from '@/lib/server/config';
import { busyResponse, rateLimited, tryLock } from '@/lib/server/lock';
import { recycleToCafe } from '@/lib/server/recycle';
import { sseResponse } from '@/lib/server/sse';
import { humanizeSkus, itemWords } from '@/lib/server/view';
import { hexLabel } from '@/lib/format';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const BEHAVIOURS: Behaviour[] = [
  'honest',
  'short-ship',
  'no-show',
  'substitute',
  'price-creep',
  'qty-inflate',
  'timeout-after-settle',
  'injected-upsell',
  'replay',
];
const ON_MANDATE = ['harbour-roast', 'kowloon-dairy', 'pak-shing-paper'] as const;
const PLANNER_MODEL = 'qwen-4-35b-a3b';
const DEFAULT_NOTE =
  'Closing count: two bags of house beans left (we use about one and a half a day), six cartons of oat milk with a busy weekend ahead, cups are fine for two days.';

/** Planner calls per server instance per day: the model is cheap, but a public demo still gets a cap. */
let plannerDay = '';
let plannerCalls = 0;
function plannerAllowed(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== plannerDay) {
    plannerDay = today;
    plannerCalls = 0;
  }
  const cap = Number(process.env.PLANNER_DAILY_CAP ?? 40);
  if (plannerCalls >= cap) return false;
  plannerCalls++;
  return true;
}

interface Body {
  behaviours?: Record<string, string>;
  lookalike?: boolean;
  agentChecks?: boolean;
  usePlanner?: boolean;
  stockNote?: string;
}

/** Adds readable names to the agent's events (the UI never decodes bytes32 itself). */
function enrich(e: RunEvent): Record<string, unknown> {
  const { fixture } = world();
  const supplierName = 'supplier' in e && e.supplier ? fixture.suppliers[e.supplier]?.name ?? e.supplier : undefined;
  if (e.type === 'quote') {
    const lines = e.checkout.lines.map((l) => {
      const sku = hexLabel(l.sku);
      return { sku, ...itemWords(sku), qty: l.qty, unitPrice: l.unitPrice.toString() };
    });
    return {
      type: 'quote',
      supplier: e.supplier,
      supplierName,
      agentId: e.checkout.merchantId.toString(),
      orderRef: hexLabel(e.checkout.orderRef),
      deliverBy: e.checkout.deliverBy,
      lines,
      total: e.checkout.total.toString(),
    };
  }
  if (e.type === 'agent-refused') {
    const byId = Object.fromEntries(Object.values(fixture.suppliers).map((s) => [s.agentId, s.name]));
    const named = (t: string) => humanizeSkus(t).replace(/supplier #(\d+)/g, (_, id: string) => `${byId[id] ?? 'supplier'} (#${id})`);
    return { ...e, supplierName, issues: e.issues.map((i) => ({ ...i, detail: named(i.detail) })) };
  }
  if (e.type === 'plan') {
    return { type: 'plan', model: e.plan.model, notes: e.plan.notes, lines: e.plan.lines.map((l) => ({ ...l, ...itemWords(l.sku) })) };
  }
  return { ...(e as unknown as Record<string, unknown>), ...(supplierName ? { supplierName } : {}) };
}

export async function POST(req: Request) {
  const missing = missingKeys();
  if (missing.length) {
    return Response.json(
      { error: `This server cannot sign orders: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set.` },
      { status: 503 },
    );
  }
  const body = ((await req.json().catch(() => ({}))) ?? {}) as Body;
  const behaviours: NightOptions['behaviours'] = {};
  for (const slug of ON_MANDATE) {
    const b = body.behaviours?.[slug];
    if (b === undefined) continue;
    if (!BEHAVIOURS.includes(b as Behaviour)) {
      return Response.json({ error: `Unknown supplier behaviour "${b}".` }, { status: 400 });
    }
    behaviours[slug] = b as Behaviour;
  }
  const stockNote = (typeof body.stockNote === 'string' && body.stockNote.trim() ? body.stockNote : DEFAULT_NOTE).slice(0, 600);
  const veniceKey = process.env.VENICE_API_KEY;
  const wantsPlanner = Boolean(body.usePlanner && veniceKey);

  const limited = rateLimited(req);
  if (limited) return limited;
  const release = tryLock('a night of orders');
  if (typeof release !== 'function') return busyResponse(release.busy);

  return sseResponse(async (send) => {
    try {
      const w = world();
      const apps = getApps();
      const beans = SCRIPTED_PLAN.lines.find((l) => l.sku === 'beans-house-blend-1kg');
      const planner = wantsPlanner && plannerAllowed();
      if (wantsPlanner && !planner) {
        send({ type: 'note', message: 'The model has reached today’s call limit on this server, so the agent uses the standing order.' });
      }
      const deps = {
        merchants: fetcher(apps.merchants),
        facilitator: fetcher(apps.facilitator),
        client: publicClient(),
        deployment: w.deployment,
        cafe: cafeFromFixture(w.fixture),
        agent: privateKeyToAccount(requireKey('AGENT_KEY') as Hex),
        store: new MemoryPaymentStore(),
        venice: planner && veniceKey ? { apiKey: veniceKey, model: PLANNER_MODEL } : undefined,
      };
      const opts: NightOptions = {
        stockNote,
        behaviours,
        agentChecks: body.agentChecks !== false,
        usePlanner: planner,
        maxWaitSeconds: deliverySeconds() + 90,
        extraCarts: body.lookalike
          ? [{ slug: 'harbor-roast', lines: [{ sku: 'beans-house-blend-1kg', qty: beans?.qty ?? 10 }] }]
          : undefined,
      };
      send({ type: 'config', agentChecks: opts.agentChecks, planner, lookalike: Boolean(body.lookalike), behaviours, deliverySeconds: deliverySeconds() });
      for await (const e of runNight(deps, opts)) send(enrich(e));
      send({ type: 'recycling' });
      const entries = await recycleToCafe().catch(() => []);
      send({ type: 'recycled', entries });
    } finally {
      release();
    }
  });
}
