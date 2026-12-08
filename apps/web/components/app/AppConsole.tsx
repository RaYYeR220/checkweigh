'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { checkCart, rulesFrom, tokenForReason, type CheckCart } from '@/lib/check';
import { periodNoun, periodWords, plural, price, shortHex, tusd } from '@/lib/format';
import { explainReason } from '@/lib/reasons';
import { postStream } from '@/lib/stream';
import { addressUrl, contractUrl, txUrl } from '@/lib/site';
import type { LiveState, StaticWorld } from '@/lib/types';
import { MandateSentence } from '../MandateSentence';
import { Sandbox, type SandboxRun } from './Sandbox';
import { useTokens } from './useTokens';

export interface StandingLine {
  supplier: string;
  text: string;
}

const BEHAVIOURS: { value: string; label: string; hint: string }[] = [
  { value: 'honest', label: 'Honest', hint: 'Delivers what was ordered.' },
  { value: 'short-ship', label: 'Ships 8 in 10', hint: 'Short delivery; the rest of the hold comes back.' },
  { value: 'no-show', label: 'Never delivers', hint: 'The agent disputes; the whole hold comes back.' },
  { value: 'substitute', label: 'Swaps in decaf', hint: 'Only the roaster sells decaf.' },
  { value: 'price-creep', label: 'Raises prices 15%', hint: 'Refused only where it passes the owner’s ceiling.' },
  { value: 'qty-inflate', label: 'Pads the quantity', hint: 'Eight more units than ordered.' },
  { value: 'timeout-after-settle', label: 'Takes payment, then times out', hint: 'The agent resends the same payment.' },
  { value: 'injected-upsell', label: 'Hides an instruction in its catalog', hint: 'Matters when the model plans.' },
  { value: 'replay', label: 'Replays its last paid cart', hint: 'A paid cart cannot be paid again.' },
];

interface Line {
  sku: string;
  item: string;
  unitOne: string;
  unitMany: string;
  qty: number;
  unitPrice: string;
}

interface Order {
  supplier: string;
  supplierName: string;
  agentId: string;
  lines: Line[];
  total: string;
  stage: 'quoted' | 'agent-refused' | 'chain-refused' | 'held' | 'delivered' | 'counted' | 'disputed' | 'settled';
  reason?: string;
  agentIssue?: { code: string; detail: string };
  holdTx?: string;
  countTx?: string;
  disputeTx?: string;
  settleTx?: string;
  delivered?: number;
  ordered?: number;
  countedValue?: string;
  complete?: boolean;
  captured?: string;
  released?: string;
  fee?: string;
  retried?: boolean;
  disputed?: boolean;
  error?: string;
}

interface LogLine {
  at: number;
  text: string;
  tx?: string;
}

type RunStatus = 'idle' | 'running' | 'done' | 'error';

export function AppConsole({ world, standing }: { world: StaticWorld; standing: StandingLine[] }) {
  const m = world.mandate;
  const rules = useMemo(() => rulesFrom(m), [m]);
  const [live, setLive] = useState<LiveState>();
  const [liveError, setLiveError] = useState<string>();
  const [view, setView] = useState<'sentence' | 'json'>('sentence');

  const [behaviours, setBehaviours] = useState<Record<string, string>>({});
  const [lookalike, setLookalike] = useState(true);
  const [agentChecks, setAgentChecks] = useState(true);
  const [usePlanner, setUsePlanner] = useState(false);
  const [stockNote, setStockNote] = useState(
    'Closing count: two bags of house beans left (we use about one and a half a day), six cartons of oat milk with a busy weekend ahead, cups are fine for two days.',
  );

  const [status, setStatus] = useState<RunStatus>('idle');
  const [runError, setRunError] = useState<string>();
  const [orders, setOrders] = useState<Order[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [waiting, setWaiting] = useState<{ until: number; left: number }>();
  const [plan, setPlan] = useState<string>();
  const [sandbox, setSandbox] = useState<SandboxRun>();
  const tokens = useTokens();

  const explorer = world.explorer;
  const local = world.mode === 'local';
  const items = useMemo(() => Object.fromEntries(m.lines.map((l) => [l.sku, l.item])), [m.lines]);
  const names = useMemo(() => Object.fromEntries(world.suppliers.map((s) => [s.agentId, s.name])), [world.suppliers]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/state?fresh=1', { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `The server answered ${res.status}.`);
      setLive(j as LiveState);
      setLiveError(undefined);
    } catch (e) {
      setLiveError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const refreshSoon = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshSoon.current);
    refreshSoon.current = setTimeout(() => void refresh(), 1200);
  }, [refresh]);

  // countdown for the demo delivery date
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setWaiting((w) => (w ? { ...w, left: Math.max(0, w.left - 1) } : w)), 1000);
    return () => clearInterval(t);
  }, [waiting?.until]); // eslint-disable-line react-hooks/exhaustive-deps

  const used = useMemo(() => {
    if (!live) return { spent: 0n, orders: 0 };
    return { spent: BigInt(m.budget) - BigInt(live.live.budgetLeft), orders: m.maxOrders - live.live.ordersLeft };
  }, [live, m.budget, m.maxOrders]);

  const addLog = (text: string, tx?: string) => setLog((l) => [...l, { at: Date.now(), text, tx }]);
  const patch = (supplier: string, p: Partial<Order>) => setOrders((os) => os.map((o) => (o.supplier === supplier ? { ...o, ...p } : o)));

  /** light the owner's sentence for a cart */
  const showCart = useCallback(
    (cart: CheckCart, extraHeld: bigint, extraOrders: number) => {
      const v = checkCart(cart, rules, { spent: used.spent + extraHeld, orders: used.orders + extraOrders });
      tokens.push({ lit: v.lit, bad: v.ok ? undefined : v.bad, badLabel: v.short });
      return v;
    },
    [rules, used, tokens],
  );

  const heldThisRun = useRef({ amount: 0n, count: 0 });

  const onEvent = useCallback(
    (e: Record<string, any>) => {
      const who = e.supplierName ?? e.supplier;
      switch (e.type) {
        case 'config':
          if (e.agentChecks === false) addLog('The agent’s own checks are off for this run. It will sign whatever it is offered; the contracts decide.');
          break;
        case 'note':
          addLog(e.message);
          break;
        case 'start':
          addLog('The night starts. The agent reads the owner’s limits from the chain.');
          break;
        case 'plan': {
          const lines = (e.lines as { qty: number; item: string; unitMany: string; supplier: string }[])
            .map((l) => `${l.qty} ${l.unitMany} of ${l.item}`)
            .join(', ');
          const by = e.model === 'scripted' ? 'The standing order' : `Planned by ${e.model}`;
          setPlan(`${by}: ${lines}.${e.notes ? ` ${e.notes}` : ''}`);
          addLog(`${by}: ${lines}.`);
          break;
        }
        case 'quote': {
          const order: Order = {
            supplier: e.supplier,
            supplierName: e.supplierName,
            agentId: e.agentId,
            lines: e.lines,
            total: e.total,
            stage: 'quoted',
            ordered: (e.lines as Line[]).reduce((s, l) => s + l.qty, 0),
          };
          setOrders((os) => [...os.filter((o) => o.supplier !== e.supplier), order]);
          showCart({ agentId: e.agentId, supplierName: e.supplierName, lines: e.lines, total: e.total }, heldThisRun.current.amount, heldThisRun.current.count);
          addLog(`${who} sends a signed cart: ${(e.lines as Line[]).map((l) => `${l.qty} ${l.unitMany} of ${l.item} at ${price(l.unitPrice, 3)}`).join(', ')} = ${tusd(e.total)}.`);
          break;
        }
        case 'agent-refused': {
          const issue = e.issues?.[0];
          patch(e.supplier, { stage: 'agent-refused', agentIssue: issue });
          addLog(`The agent turns ${who} down: ${issue?.detail ?? 'the cart does not match the order'}. Nothing is signed.`);
          break;
        }
        case 'signed':
          addLog(`The agent signs a closed payment mandate for ${who}.`);
          break;
        case 'retry':
          patch(e.supplier, { retried: true });
          addLog(`${who} did not answer. The agent resends the same signed payment, never a second one.`);
          break;
        case 'held':
          heldThisRun.current = { amount: heldThisRun.current.amount + BigInt(e.amount), count: heldThisRun.current.count + 1 };
          patch(e.supplier, { stage: 'held', holdTx: e.transaction });
          addLog(`Held ${tusd(e.amount)} for ${who}. Payment seen, not final.`, e.transaction);
          scheduleRefresh();
          break;
        case 'chain-refused': {
          setOrders((os) => {
            const o = os.find((x) => x.supplier === e.supplier);
            const key = tokenForReason(e.reason, m, o ? { agentId: o.agentId, supplierName: o.supplierName, lines: o.lines, total: o.total } : undefined);
            if (key) tokens.push({ lit: [], bad: key, badLabel: explainReason(e.reason, { items, suppliers: names }).label, strikeOnly: true });
            return os.map((x) => (x.supplier === e.supplier ? { ...x, stage: 'chain-refused', reason: e.reason } : x));
          });
          addLog(`The contracts refuse ${who}: ${explainReason(e.reason, { items, suppliers: names }).label}. Nothing is held.`);
          break;
        }
        case 'delivery': {
          const n = (e.delivered as { qty: number }[]).reduce((s, d) => s + d.qty, 0);
          patch(e.supplier, { stage: 'delivered', delivered: n });
          addLog(n === 0 ? `Nothing arrives from ${who}.` : `${who} delivers ${n} ${n === 1 ? 'unit' : 'units'}.`);
          break;
        }
        case 'counted-in':
          patch(e.supplier, { stage: 'counted', countTx: e.transaction, countedValue: e.value, complete: e.complete });
          addLog(`The café counts in ${who}’s delivery, worth ${tusd(e.value)}${e.complete ? '' : ', short of the order'}.`, e.transaction);
          break;
        case 'disputed':
          patch(e.supplier, { stage: 'disputed', disputed: true, disputeTx: e.transaction });
          addLog(`The agent disputes ${who}’s order: nothing arrived.`, e.transaction);
          break;
        case 'waiting':
          setWaiting({ until: e.until, left: e.seconds });
          addLog(`Waiting ${e.seconds} s for the delivery date on the demo clock before closing the short and missing deliveries.`);
          break;
        case 'settled':
          setWaiting(undefined);
          patch(e.supplier, { stage: 'settled', settleTx: e.transaction, captured: e.captured, released: e.released, fee: e.fee });
          addLog(
            BigInt(e.captured) > 0n
              ? `Paid ${who} ${tusd(e.captured)} for what arrived${BigInt(e.released) > 0n ? `; ${tusd(e.released)} back to the café` : ''}. Payment final.`
              : `${tusd(e.released)} back to the café from ${who}’s hold. Nothing paid.`,
            e.transaction,
          );
          scheduleRefresh();
          break;
        case 'error':
          if (e.supplier) patch(e.supplier, { error: e.message });
          addLog(e.supplier ? `${who}: ${e.message}` : e.message);
          break;
        case 'done':
          addLog('The night is over.');
          break;
        case 'recycling':
          addLog('Demo upkeep: the simulated suppliers send their takings back to the café for the next visitor.');
          break;
        case 'recycled': {
          const sent = (e.entries as { name: string; amount: string; transaction?: string; skipped?: string }[]).filter((x) => x.transaction && !x.skipped);
          if (sent.length) addLog(`Returned to the café: ${sent.map((x) => `${tusd(x.amount, 4)} from ${x.name}`).join(', ')}.`);
          const skipped = (e.entries as { name: string; skipped?: string }[]).filter((x) => x.skipped);
          if (skipped.length) addLog(`Not returned: ${skipped.map((x) => `${x.name} (${x.skipped})`).join(', ')}.`);
          break;
        }
        case 'end':
          setStatus((s) => (s === 'running' ? 'done' : s));
          setWaiting(undefined);
          void refresh();
          break;
      }
    },
    [items, m, names, refresh, scheduleRefresh, showCart, tokens],
  );

  const runNight = async () => {
    setStatus('running');
    setRunError(undefined);
    setOrders([]);
    setLog([]);
    setPlan(undefined);
    setWaiting(undefined);
    heldThisRun.current = { amount: 0n, count: 0 };
    tokens.clear();
    try {
      await postStream('/api/agent/night', { behaviours, lookalike, agentChecks, usePlanner, stockNote: usePlanner ? stockNote : undefined }, onEvent);
      setStatus((s) => (s === 'running' ? 'done' : s));
    } catch (err) {
      setStatus('error');
      setRunError((err as Error).message);
    }
  };

  const busy = status === 'running' || sandbox?.status === 'running';
  const liveTotals = useMemo(() => {
    const held = orders.reduce((s, o) => s + (o.holdTx || ['held', 'delivered', 'counted', 'disputed', 'settled'].includes(o.stage) ? BigInt(o.total) : 0n), 0n);
    const paid = orders.reduce((s, o) => s + BigInt(o.captured ?? 0), 0n);
    const back = orders.reduce((s, o) => s + BigInt(o.released ?? 0), 0n);
    const refused = orders.filter((o) => o.stage === 'agent-refused' || o.stage === 'chain-refused').length;
    return { held, paid, back, refused };
  }, [orders]);

  const budgetUsed = used.spent;
  const budgetPct = Math.min(100, Number((budgetUsed * 1000n) / (BigInt(m.budget) || 1n)) / 10);
  const ordersUsed = used.orders;
  const ordersPct = Math.min(100, (ordersUsed / (m.maxOrders || 1)) * 100);
  const period = periodNoun(m.period);

  return (
    <>
      <div className="apphead">
        <div>
          <h1>Tonight at {world.cafe.name}</h1>
          <p>
            The café’s purchasing agent orders overnight. Every order is a hold on Aevum, checked against the owner’s
            mandate; suppliers are paid for what the café counts in.
          </p>
        </div>
        <div className="pills" aria-live="polite">
          <span className="pill">
            <span className="dot" aria-hidden="true" />
            {local ? 'Local fork of Aevum testnet' : 'QDay Aevum testnet'}
          </span>
          <span className="pill">
            Block <b>{live ? Number(live.block).toLocaleString('en-US') : '…'}</b>
          </span>
        </div>
      </div>

      {liveError ? (
        <p className="notice warn" role="status" style={{ marginBottom: 32 }}>
          <b>Could not read the café from the chain.</b> {liveError}{' '}
          <button type="button" className="btn ghost sm" style={{ marginLeft: 8 }} onClick={() => void refresh()}>
            Try again
          </button>
        </p>
      ) : null}

      <div className="console">
        {/* ── the mandate ── */}
        <div className="col sticky">
          <section className="panel" aria-labelledby="mandate-title">
            <div className="panel-head">
              <h2 className="panel-title" id="mandate-title">
                Mandate
              </h2>
              <div className="seg" role="group" aria-label="Show the mandate as">
                <button type="button" aria-pressed={view === 'sentence'} onClick={() => setView('sentence')}>
                  Sentence
                </button>
                <button type="button" aria-pressed={view === 'json'} onClick={() => setView('json')}>
                  AP2 JSON
                </button>
              </div>
            </div>
            {view === 'sentence' ? (
              <MandateSentence mandate={m} className="small" lit={tokens.lit} bad={tokens.bad?.key} badLabel={tokens.bad?.label} />
            ) : (
              <pre className="json" tabIndex={0} aria-label="The mandate as AP2 open checkout and payment mandates">
                {JSON.stringify({ checkout_mandate: world.ap2.checkout, payment_mandate: world.ap2.payment }, null, 2)}
              </pre>
            )}
            <div className="owner">
              <p>
                Signed once by the owner’s hybrid account: ECDSA and <span className="nb">ML-DSA-65</span>, both verified on-chain.
              </p>
              <p className="fine">
                ML-DSA key hash <span className="mono">{shortHex(world.cafe.pqPublicKeyHash, 10, 6)}</span>
              </p>
              <p className="fine links">
                <a className="link ext" href={contractUrl(world.hybridValidator, explorer)} target="_blank" rel="noreferrer">
                  HybridValidator
                </a>
                <a className="link ext" href={txUrl(world.cafe.setupUserOpTx, explorer)} target="_blank" rel="noreferrer">
                  Mandate user operation
                </a>
              </p>
            </div>
          </section>

        </div>

        {/* ── tonight's run ── */}
        <div className="col">
          <section className="panel" aria-labelledby="run-title">
            <h2 id="run-title">Run tonight’s orders</h2>
            <p className="lead">
              Choose how each supplier behaves, then let the agent order. Every step below is a transaction on{' '}
              {local ? 'the local fork' : 'Aevum testnet'}.
            </p>
            <div className="controls">
              {standing.map((s) => {
                const sup = world.suppliers.find((x) => x.slug === s.supplier);
                const id = `beh-${s.supplier}`;
                const value = behaviours[s.supplier] ?? 'honest';
                return (
                  <div className="ctl" key={s.supplier}>
                    <label htmlFor={id}>
                      {sup?.name ?? s.supplier}
                      <small>{s.text}</small>
                    </label>
                    <select
                      id={id}
                      className="select"
                      value={value}
                      disabled={busy}
                      onChange={(e) => setBehaviours((b) => ({ ...b, [s.supplier]: e.target.value }))}
                    >
                      {BEHAVIOURS.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
              <label className="switch">
                <input type="checkbox" checked={lookalike} disabled={busy} onChange={(e) => setLookalike(e.target.checked)} />
                <span className="knob" aria-hidden="true" />
                <span className="txt">
                  Offer a cart from the lookalike “{world.suppliers.find((s) => !s.onMandate)?.name ?? 'Harbor Roast'}”
                  <small>One letter off, a little cheaper, and not on the mandate.</small>
                </span>
              </label>
              <label className="switch">
                <input type="checkbox" checked={!agentChecks} disabled={busy} onChange={(e) => setAgentChecks(!e.target.checked)} />
                <span className="knob" aria-hidden="true" />
                <span className="txt">
                  Compromised agent
                  <small>The agent’s own checks are switched off and it signs anything. The contracts still refuse.</small>
                </span>
              </label>
              <label className={`switch${live && !live.planner ? ' disabled' : ''}`}>
                <input
                  type="checkbox"
                  checked={usePlanner}
                  disabled={busy || (live ? !live.planner : true)}
                  onChange={(e) => setUsePlanner(e.target.checked)}
                />
                <span className="knob" aria-hidden="true" />
                <span className="txt">
                  Ask the model to plan
                  <small>
                    {live && !live.planner
                      ? 'No model key on this server, so the agent uses the standing order.'
                      : 'A small open model (qwen-4-35b-a3b on Venice) reads the stock note and the catalogs. It only proposes.'}
                  </small>
                </span>
              </label>
              {usePlanner ? (
                <label style={{ display: 'block', paddingBottom: 18, borderBottom: '1px solid var(--line)' }}>
                  <span className="sr-only">Stock note for the model</span>
                  <textarea className="textarea" value={stockNote} maxLength={600} disabled={busy} onChange={(e) => setStockNote(e.target.value)} />
                </label>
              ) : null}
            </div>
            <div className="runbar">
              <button type="button" className="btn primary" onClick={() => void runNight()} disabled={busy || (live ? !live.signer.ready : false)}>
                {status === 'running' ? 'Running the night…' : status === 'done' ? 'Run the night again' : 'Run tonight’s orders'}
              </button>
              <p>
                About a minute. Short and missing deliveries settle when the delivery date passes on a{' '}
                {live?.deliverySeconds ?? 45}-second demo clock.
              </p>
            </div>
            {live && !live.signer.ready ? (
              <p className="notice warn" style={{ marginTop: 20 }}>
                This server has no signing keys ({live.signer.missing.join(', ')}), so it can show the café but not order for it.
              </p>
            ) : null}
            {live && live.live.ordersLeft === 0 ? (
              <p className="notice warn" style={{ marginTop: 20 }}>
                The mandate’s {m.maxOrders} orders for {period} are used. Run it anyway to watch the policy refuse every new hold.
              </p>
            ) : null}
            {runError ? (
              <p className="notice err" role="alert" style={{ marginTop: 20 }}>
                {runError}
              </p>
            ) : null}
          </section>

          {status !== 'idle' || orders.length ? (
            <>
              <dl className="totals" aria-live="polite">
                <div>
                  <dt>Held</dt>
                  <dd>
                    {tusd(liveTotals.held)}
                    <small>payment seen</small>
                  </dd>
                </div>
                <div>
                  <dt>Paid</dt>
                  <dd>
                    {tusd(liveTotals.paid)}
                    <small>payment final</small>
                  </dd>
                </div>
                <div>
                  <dt>Returned</dt>
                  <dd>
                    {tusd(liveTotals.back)}
                    <small>back to the café</small>
                  </dd>
                </div>
                <div>
                  <dt>Refused</dt>
                  <dd>
                    {liveTotals.refused}
                    <small>nothing held</small>
                  </dd>
                </div>
              </dl>
              {plan ? <p className="fine">{plan}</p> : null}
              {waiting ? (
                <p className="notice" role="status">
                  <b>Waiting {waiting.left} s for the delivery date.</b> Deliveries run on a demo clock. Once the date passes,
                  short orders are paid for what arrived and the rest of each hold goes back to the café.
                </p>
              ) : null}
              <div className="orders">
                {orders.map((o) => (
                  <OrderCard key={o.supplier} o={o} explorer={explorer} items={items} names={names} />
                ))}
                {status === 'running' && orders.length === 0 ? <p className="fine">The agent is reading the catalogs and planning…</p> : null}
              </div>
              {log.length ? (
                <details className="log" open>
                  <summary>The agent’s log</summary>
                  <ol>
                    {log.map((l, i) => (
                      <li key={i}>
                        <span className="t">{new Date(l.at).toLocaleTimeString('en-GB')}</span>
                        {l.text}{' '}
                        {l.tx ? (
                          <a className="link mono" href={txUrl(l.tx, explorer)} target="_blank" rel="noreferrer">
                            {shortHex(l.tx)}
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </details>
              ) : null}
            </>
          ) : (
            <p className="fine" style={{ padding: '0 4px' }}>
              Nothing has run in this window yet. The café’s recent holds on the chain are listed under the supplier tests.
            </p>
          )}
        </div>

        {/* ── be the supplier ── */}
        <div className="col side">
          <section className="panel" aria-labelledby="money-title">
            <h2 className="panel-title" id="money-title">
              The café’s account
            </h2>
            <div style={{ marginTop: 22 }}>
              <p className="balance">
                {live ? tusd(live.balance) : '…'}
                <small>tUSD8 in the café’s account</small>
              </p>
              <p className="fine" style={{ marginTop: 10 }}>
                <a className="link mono" href={addressUrl(world.cafe.account, explorer)} target="_blank" rel="noreferrer">
                  {shortHex(world.cafe.account)}
                </a>
              </p>
            </div>
            <div className="meter" style={{ marginTop: 28 }}>
              <div className="row">
                <span>Budget used {period}</span>
                <span>
                  <b>{live ? tusd(budgetUsed) : '…'}</b> of {tusd(m.budget)}
                </span>
              </div>
              <div className="track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={budgetPct} aria-label={`Budget used ${period}`}>
                <i style={{ width: `${budgetPct}%` }} />
              </div>
            </div>
            <div className="meter">
              <div className="row">
                <span>Orders placed {period}</span>
                <span>
                  <b>{live ? ordersUsed : '…'}</b> of {m.maxOrders}
                </span>
              </div>
              <div className="track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={ordersPct} aria-label={`Orders placed ${period}`}>
                <i style={{ width: `${ordersPct}%` }} />
              </div>
            </div>
            <p className="fine" style={{ marginTop: 20 }}>
              Read from CheckweighPolicy. A hold counts against the budget; what is released comes back to it. The limits reset{' '}
              {periodWords(m.period).replace('a ', 'every ')}.
            </p>
            <dl className="facts" style={{ marginTop: 26 }}>
              <div>
                <dt>Mandate</dt>
                <dd>
                  {live ? (live.live.active ? 'Active' : 'Revoked or expired: the agent can spend nothing') : 'Reading…'}
                  <small className="mono">{shortHex(m.id, 10, 6)}</small>
                </dd>
              </div>
              <div>
                <dt>Agent key</dt>
                <dd>
                  <a className="link mono" href={addressUrl(world.cafe.agent, explorer)} target="_blank" rel="noreferrer">
                    {shortHex(world.cafe.agent)}
                  </a>
                  <small>A session key that can sign only what the mandate allows.</small>
                </dd>
              </div>
            </dl>
          </section>
          <Sandbox
            disabled={status === 'running' || (live ? !live.signer.ready : false)}
            explorer={explorer}
            items={items}
            names={names}
            run={sandbox}
            setRun={setSandbox}
            onCart={(cart) => showCart(cart, 0n, 0)}
            onRefusal={(reason, cart) => {
              if (!reason.startsWith('checkweigh_')) return;
              const key = tokenForReason(reason, m, cart);
              if (key) tokens.push({ lit: [], bad: key, badLabel: explainReason(reason, { items, suppliers: names }).label, strikeOnly: true });
            }}
            onDone={() => void refresh()}
          />
          <section className="panel" aria-labelledby="recent-title">
            <h2 className="panel-title" id="recent-title">
              Recent holds on the chain
            </h2>
            {!live ? (
              <p className="fine" style={{ marginTop: 14 }}>
                Reading the last few thousand blocks…
              </p>
            ) : live.activity.length === 0 ? (
              <p className="fine" style={{ marginTop: 14 }}>
                No holds from the café in the last few thousand blocks. Run the night to place some.
              </p>
            ) : (
              <ol className="activity">
                {live.activity.slice(0, 6).map((a) => (
                  <li key={a.paymentInfoHash}>
                    <b style={{ fontWeight: 500 }}>
                      {a.supplier ? (
                        <Link className="link who" href={`/suppliers/${a.supplier}`} title={`${a.supplierName}’s statement`}>
                          {a.supplierName}
                        </Link>
                      ) : (
                        a.supplierName
                      )}
                      , {tusd(a.amount)}
                    </b>
                    <a className="link" href={txUrl(a.closeTx ?? a.holdTx, explorer)} target="_blank" rel="noreferrer">
                      {shortHex(a.closeTx ?? a.holdTx)}
                    </a>
                    <span>
                      {a.status === 'settled'
                        ? `Paid ${tusd(a.captured)}${BigInt(a.released) > 0n ? `, ${tusd(a.released)} returned` : ''}${a.fillRate !== undefined ? `, fill rate ${a.fillRate}%` : ''}`
                        : a.status === 'released'
                          ? `Released in full, nothing paid`
                          : a.status === 'part-paid'
                            ? `Paid ${tusd(a.captured)} so far, the rest still held`
                            : a.status === 'counted-in'
                              ? 'Counted in, waiting to settle'
                              : 'Held, waiting for delivery'}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <p className="fine" style={{ marginTop: 16 }}>
              <Link className="link" href="/suppliers">
                Supplier statements
              </Link>
              : every order with each supplier, held, paid and returned, with a CSV for reconciliation.
            </p>
          </section>
          <p className="fine" style={{ padding: '0 4px' }}>
            What is simulated: Lantern Lane Café and its suppliers are businesses run by this demo, deliveries arrive on a{' '}
            {live?.deliverySeconds ?? 45}-second clock, and the café’s float is small testnet money. After each run the
            simulated suppliers send their takings back to the café, so the next visitor can run the night again.
            {local ? ' This page is connected to a local fork, so explorer links do not resolve.' : ''}
          </p>
        </div>
      </div>
    </>
  );
}

const STAGES = ['Cart', 'Held', 'Delivered', 'Counted in', 'Settled'] as const;

function OrderCard({ o, explorer, items, names }: { o: Order; explorer: string; items: Record<string, string>; names: Record<string, string> }) {
  const refused = o.stage === 'agent-refused' || o.stage === 'chain-refused';
  const reached = refused
    ? 0
    : o.stage === 'quoted'
      ? 0
      : o.stage === 'held'
        ? 1
        : o.stage === 'delivered'
          ? 2
          : o.stage === 'counted' || o.stage === 'disputed'
            ? 3
            : 4;
  const tx = [undefined, o.holdTx, undefined, o.countTx ?? o.disputeTx, o.settleTx];
  const chip = refused
    ? { cls: 'no', text: o.stage === 'agent-refused' ? 'Refused by the agent' : 'Refused by the contracts' }
    : o.stage === 'settled'
      ? { cls: 'final', text: BigInt(o.captured ?? 0) > 0n ? 'Payment final' : 'Released' }
      : o.stage === 'quoted'
        ? { cls: '', text: 'Checking' }
        : { cls: 'ok', text: 'Payment seen' };
  const l = o.lines[0];
  const explained = o.reason ? explainReason(o.reason, { items, suppliers: names }) : undefined;
  return (
    <article className={`order${refused ? ' refused' : ''}`} aria-label={`${o.supplierName} order`}>
      <div className="order-head">
        <div>
          <h3>{o.supplierName}</h3>
          <p>
            {o.lines.map((x) => `${plural(x.qty, x.unitOne, x.unitMany)} of ${x.item} at ${price(x.unitPrice, 3)}`).join(', ')} ={' '}
            {tusd(o.total)} tUSD8
          </p>
        </div>
        <span className={`chip ${chip.cls}`}>{chip.text}</span>
      </div>
      {!refused ? (
        <div className="track-stages">
          {STAGES.map((s, i) => {
            const done = i <= reached;
            const label = i === 3 && o.disputed ? 'Disputed' : i === 2 && o.delivered !== undefined ? `Delivered ${o.delivered} of ${o.ordered}` : s;
            return (
              <div key={s} className={`stg${done ? ' done' : ''}${done && i === 4 ? ' final' : ''}${i === reached + 1 ? ' now' : ''}`}>
                <i aria-hidden="true" />
                {label}
                {tx[i] && done ? (
                  <>
                    <br />
                    <a href={txUrl(tx[i]!, explorer)} target="_blank" rel="noreferrer" aria-label={`${s} transaction`}>
                      {shortHex(tx[i], 6, 4)}
                    </a>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {o.stage === 'agent-refused' && o.agentIssue ? (
        <p className="reason">
          {capital(o.agentIssue.detail)}. The agent’s own check caught it, so nothing was signed and nothing was held.
        </p>
      ) : null}
      {o.stage === 'chain-refused' && explained ? (
        <p className="reason">
          {explained.sentence} {explained.by ? `Refused by ${explained.by}.` : ''} <code>{o.reason}</code>
        </p>
      ) : null}
      {o.stage === 'settled' ? (
        <p className="money">
          <span>
            Paid <b>{tusd(o.captured)}</b>
          </span>
          <span>
            Returned <b>{tusd(o.released)}</b>
          </span>
          {BigInt(o.fee ?? 0) > 0n ? (
            <span>
              Checkweigh fee <b>{price(o.fee, 4)}</b>
            </span>
          ) : null}
        </p>
      ) : null}
      {o.retried ? <p className="reason">The supplier took the payment and went quiet. The agent resent the same signed payment and got the original hold back; it was never charged twice.</p> : null}
      {o.error ? <p className="reason">{o.error}</p> : null}
    </article>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
