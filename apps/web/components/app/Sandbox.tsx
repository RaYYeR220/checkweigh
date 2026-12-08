'use client';

import type { CheckCart } from '@/lib/check';
import { shortHex, tusd } from '@/lib/format';
import { txUrl } from '@/lib/site';
import { postStream } from '@/lib/stream';

export interface SandboxStep {
  n: number;
  who: string;
  status: 'ok' | 'refused' | 'info' | 'wait';
  title: string;
  detail?: string;
  reason?: string;
  by?: string;
  tx?: string;
  final?: boolean;
}

export interface SandboxRun {
  action: string;
  status: 'running' | 'done' | 'error';
  steps: SandboxStep[];
  result?: { outcome: string; before: string; afterRun: string; after: string; recycled: { name: string; amount: string; transaction?: string }[] };
  error?: string;
}

const ACTIONS: { id: string; title: string; line: string }[] = [
  { id: 'overbill', title: 'Bill for 10, deliver 8', line: 'The café counts in 8 bags. You capture 10.' },
  { id: 'substitute', title: 'Swap in decaf', line: 'A cart with decaf instead of the house blend.' },
  { id: 'price-creep', title: 'Raise the price 15%', line: 'Still inside the per-order limit.' },
  { id: 'pad-quantity', title: 'Pad the quantity', line: 'Eight more bags than ordered.' },
  { id: 'replay', title: 'Replay a paid cart', line: 'Present yesterday’s paid cart again.' },
  { id: 'redirect', title: 'Change the payout wallet', line: '“We changed banks, pay this address.”' },
  { id: 'lookalike', title: 'Pose as “Harbor Roast”', line: 'One letter off the café’s roaster.' },
];

const WHO: Record<string, string> = {
  supplier: 'Supplier',
  agent: 'Café’s agent',
  facilitator: 'Facilitator',
  chain: 'Aevum',
  cafe: 'Café',
  clock: 'Demo clock',
};

export function Sandbox(props: {
  disabled: boolean;
  explorer: string;
  items: Record<string, string>;
  names: Record<string, string>;
  run?: SandboxRun;
  setRun: (f: (r: SandboxRun | undefined) => SandboxRun | undefined) => void;
  onCart: (cart: CheckCart) => void;
  onRefusal: (reason: string, cart?: CheckCart) => void;
  onDone: () => void;
}) {
  const { run, setRun, explorer } = props;
  const busy = run?.status === 'running';

  const start = async (action: string) => {
    setRun(() => ({ action, status: 'running', steps: [] }));
    let cart: CheckCart | undefined;
    try {
      await postStream(`/api/sandbox/${action}`, {}, (e) => {
        if (e.type === 'step') {
          if (e.cart) {
            cart = { agentId: e.cart.agentId, supplierName: props.names[e.cart.agentId] ?? `identity #${e.cart.agentId}`, lines: e.cart.lines, total: e.cart.total };
            props.onCart(cart);
          }
          if (e.status === 'refused' && e.reason && e.who === 'chain') props.onRefusal(e.reason, cart);
          setRun((r) => (r ? { ...r, steps: [...r.steps.filter((s) => s.n !== e.n), e as SandboxStep] } : r));
        } else if (e.type === 'result') {
          setRun((r) => (r ? { ...r, result: e as SandboxRun['result'] } : r));
        } else if (e.type === 'error') {
          setRun((r) => (r ? { ...r, error: e.message } : r));
        } else if (e.type === 'end') {
          setRun((r) => (r ? { ...r, status: r.error ? 'error' : 'done' } : r));
        }
      });
      setRun((r) => (r && r.status === 'running' ? { ...r, status: 'done' } : r));
    } catch (err) {
      setRun((r) => (r ? { ...r, status: 'error', error: (err as Error).message } : r));
    } finally {
      props.onDone();
    }
  };

  const current = ACTIONS.find((a) => a.id === run?.action);
  return (
    <section className="panel" aria-labelledby="sandbox-title">
      <h2 id="sandbox-title">Be the supplier</h2>
      <p className="lead">
        You run one of the café’s suppliers. Try to get paid for something the café didn’t agree to. Each attempt is a real
        transaction; the café’s agent has its checks off for these tests, so what stops you is the contracts.
      </p>
      <div className="attacks">
        {ACTIONS.map((a) => (
          <button
            type="button"
            key={a.id}
            className="attack"
            onClick={() => void start(a.id)}
            disabled={props.disabled || busy}
            aria-busy={busy && run?.action === a.id}
          >
            <b>{a.title}</b>
            <span>{a.line}</span>
            <i className="go" aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
                <path d="M2 6h8M6.5 2.5 10 6l-3.5 3.5" />
              </svg>
            </i>
          </button>
        ))}
      </div>
      {run ? (
        <div aria-live="polite">
          <h3 className="sr-only">{current?.title}</h3>
          <ol className="steps-list">
            {run.steps.map((s) => {
              return (
                <li key={s.n} className={`sb-step ${s.status}${s.final ? ' final' : ''}`}>
                  <i aria-hidden="true" />
                  <div>
                    <b>{s.title}</b>
                    {s.detail ? <p>{s.detail}</p> : null}
                    <span className="meta">
                      <span>{WHO[s.who] ?? s.who}</span>
                      {s.reason ? <code>{s.reason}</code> : null}
                      {s.tx ? (
                        <a className="link" href={txUrl(s.tx, explorer)} target="_blank" rel="noreferrer">
                          {s.status === 'refused' ? 'Reverted transaction' : 'Transaction'} {shortHex(s.tx)}
                        </a>
                      ) : null}
                    </span>
                  </div>
                </li>
              );
            })}
            {busy ? (
              <li className="sb-step wait">
                <i aria-hidden="true" />
                <div>
                  <b>Working on Aevum…</b>
                </div>
              </li>
            ) : null}
          </ol>
          {run.result ? <Result r={run.result} /> : null}
          {run.error ? (
            <p className="notice err" role="alert" style={{ marginTop: 18 }}>
              {run.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function Result({ r }: { r: NonNullable<SandboxRun['result']> }) {
  const before = BigInt(r.before);
  const afterRun = BigInt(r.afterRun);
  const spent = before - afterRun;
  if (r.outcome === 'refused' || r.outcome === 'refused-after-setup') {
    return (
      <p className="sb-result">
        <b>Refused. You were paid nothing.</b>{' '}
        {r.outcome === 'refused'
          ? `The café’s balance did not move: ${tusd(before)} before, ${tusd(afterRun)} after.`
          : `The only money that moved was the honest one-bag order the café counted in first.`}
      </p>
    );
  }
  if (r.outcome === 'settled') {
    return (
      <p className="sb-result">
        <b>You were paid {tusd(spent)} tUSD8, for what the café counted in.</b> The bill for the rest was refused and that part of the hold
        went back to the café.
        {r.recycled.length ? ' Your takings were then sent back to the café for the next visitor.' : ''}
      </p>
    );
  }
  if (r.outcome === 'held') return <p className="sb-result">A hold was placed. This should not happen for this test; please report it.</p>;
  return <p className="sb-result">Nothing was attempted on the chain.</p>;
}
