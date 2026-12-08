'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { checkCart, rulesFrom, type Rules, type TokenKey, type Verdict } from '@/lib/check';
import { plural, price, tusd } from '@/lib/format';
import type { CartView, MandateView } from '@/lib/types';
import { MandateSentence } from './MandateSentence';

type Phase = 'enter' | 'in' | 'leave-ok' | 'leave-no';
interface Row {
  cart: CartView;
  verdict?: Verdict;
  phase: Phase;
}

const STEP: Record<string, bigint | number> = { qty: 1, price: 1000n, order: 50000n, budget: 50000n, count: 1 };

/**
 * The landing object: the owner's mandate as one sentence, with tonight's carts checked against it one by one.
 * A cart lights the words it passes and becomes a hold, or strikes the word it breaks and slides out refused.
 * Any word can be changed; the night re-checks against the new sentence.
 */
export function HeroMandate({ mandate, night, cafe }: { mandate: MandateView; night: CartView[]; cafe: string }) {
  const base = useMemo(() => rulesFrom(mandate), [mandate]);
  const [rules, setRules] = useState<Rules>(base);
  const [lit, setLit] = useState<ReadonlySet<TokenKey>>(new Set());
  const [bad, setBad] = useState<{ key: TokenKey; label: string }>();
  const [row, setRow] = useState<Row>();
  const [done, setDone] = useState(0);
  const [clock, setClock] = useState('');
  const [hint, setHint] = useState<string>();
  const [editor, setEditor] = useState<{ key: TokenKey; left: number; top: number }>();
  const card = useRef<HTMLElement>(null);
  const run = useRef(0);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  const resolve = useCallback(
    (r: Rules) => {
      let spent = 0n;
      let orders = 0;
      return night.map((c) => {
        const v = checkCart(c, r, { spent, orders });
        if (v.ok) {
          spent += v.total;
          orders++;
        }
        return v;
      });
    },
    [night],
  );
  const verdicts = useMemo(() => resolve(rules), [resolve, rules]);

  const play = useCallback(
    async (start: number, id: number) => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const live = () => id === run.current;
      let i = start;
      while (live()) {
        if (i === 0) {
          setDone(0);
          await wait(600);
          if (!live()) return;
        }
        const c = night[i];
        const v = resolve(rulesRef.current)[i];
        setClock(`checking ${c.time ?? ''}`);
        setRow({ cart: c, phase: 'enter' });
        await wait(60);
        setRow({ cart: c, phase: 'in' });
        await wait(700);
        if (!live()) return;
        for (const k of v.lit) {
          setLit((prev) => new Set(prev).add(k));
          await wait(150);
          if (!live()) return;
        }
        if (!v.ok && v.bad) {
          await wait(140);
          setBad({ key: v.bad, label: v.short ?? 'refused' });
        }
        setRow({ cart: c, verdict: v, phase: 'in' });
        setDone(i + 1);
        await wait(v.ok ? 2600 : 3400);
        if (!live()) return;
        setRow({ cart: c, verdict: v, phase: v.ok ? 'leave-ok' : 'leave-no' });
        setLit(new Set());
        setBad(undefined);
        await wait(720);
        if (!live()) return;
        i = (i + 1) % night.length;
        if (i === 0) {
          setClock('07:00, night closed');
          setRow(undefined);
          await wait(2000);
        }
      }
    },
    [night, resolve],
  );

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const last = night.length - 1;
    if (reduced) {
      const v = resolve(rulesRef.current)[last];
      setDone(night.length);
      setRow({ cart: night[last], verdict: v, phase: 'in' });
      setLit(new Set(v.lit));
      if (v.bad) setBad({ key: v.bad, label: v.short ?? 'refused' });
      setClock('07:00, night closed');
      return;
    }
    setDone(last);
    const id = ++run.current;
    const t = setTimeout(() => play(last, id), 500);
    return () => {
      clearTimeout(t);
      run.current++;
    };
  }, [night, play, resolve]);

  const recheck = (next: Rules) => {
    setRules(next);
    const id = ++run.current;
    setLit(new Set());
    setBad(undefined);
    setRow(undefined);
    setDone(night.length);
    const held = resolve(next).filter((v) => v.ok).length;
    setHint(`Re-checked tonight’s ${night.length} carts: ${held} held, ${night.length - held} refused.`);
    setClock('mandate edited');
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setTimeout(() => id === run.current && play(0, id), 1600);
  };

  const onToken = (key: TokenKey, el: HTMLElement) => {
    const [kind, arg] = key.split(':');
    if (kind === 'sup' || kind === 'item') {
      setEditor(undefined);
      const field = kind === 'sup' ? 'suppliers' : 'items';
      recheck({ ...rules, [field]: { ...rules[field], [arg]: !rules[field][arg] } });
      return;
    }
    const c = card.current!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    setEditor({ key, left: r.left - c.left, top: r.bottom - c.top + 8 });
  };

  const valueOf = (key: TokenKey, r: Rules = rules): string => {
    const [kind, arg] = key.split(':');
    if (kind === 'qty') {
      const l = mandate.lines.find((x) => x.sku === arg)!;
      return plural(r.qty[arg], l.unitOne, l.unitMany);
    }
    if (kind === 'price') return price(r.price[arg], 3);
    if (kind === 'order') return tusd(r.perOrder);
    if (kind === 'budget') return tusd(r.budget);
    if (kind === 'count') return plural(r.maxOrders, 'order');
    return '';
  };

  const nudge = (key: TokenKey, dir: 1 | -1) => {
    const [kind, arg] = key.split(':');
    const next: Rules = { ...rules, qty: { ...rules.qty }, price: { ...rules.price } };
    if (kind === 'qty') next.qty[arg] = Math.max(1, rules.qty[arg] + dir);
    if (kind === 'price') next.price[arg] = rules.price[arg] + BigInt(dir) * (STEP.price as bigint) || (STEP.price as bigint);
    if (kind === 'order') next.perOrder = rules.perOrder + BigInt(dir) * (STEP.order as bigint) || (STEP.order as bigint);
    if (kind === 'budget') next.budget = rules.budget + BigInt(dir) * (STEP.budget as bigint) || (STEP.budget as bigint);
    if (kind === 'count') next.maxOrders = Math.max(1, rules.maxOrders + dir);
    if (next.price[arg] !== undefined && next.price[arg] < (STEP.price as bigint)) next.price[arg] = STEP.price as bigint;
    if (next.perOrder < (STEP.order as bigint)) next.perOrder = STEP.order as bigint;
    if (next.budget < (STEP.budget as bigint)) next.budget = STEP.budget as bigint;
    recheck(next);
  };

  useEffect(() => {
    if (!editor) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      const t = e.target as HTMLElement | null;
      if (e instanceof MouseEvent && (t?.closest('.editor') || t?.closest('.tok'))) return;
      setEditor(undefined);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [editor]);

  const edited = useMemo(() => {
    const s = new Set<TokenKey>();
    for (const l of mandate.lines) {
      if (rules.qty[l.sku] !== base.qty[l.sku]) s.add(`qty:${l.sku}`);
      if (rules.price[l.sku] !== base.price[l.sku]) s.add(`price:${l.sku}`);
    }
    if (rules.perOrder !== base.perOrder) s.add('order');
    if (rules.budget !== base.budget) s.add('budget');
    if (rules.maxOrders !== base.maxOrders) s.add('count');
    return s;
  }, [rules, base, mandate.lines]);

  const resolved = night.slice(0, done).map((c, i) => ({ cart: c, v: verdicts[i] }));
  const held = resolved.filter((x) => x.v.ok);
  const refused = resolved.filter((x) => !x.v.ok);
  const heldTotal = held.reduce((s, x) => s + x.v.total, 0n);

  return (
    <div className="stage reveal d4">
      <article className="cell mandate" ref={card} aria-label="The owner’s mandate, checked against tonight’s carts">
        <header className="m-head">
          <b>Mandate</b>
          <span className="meta">{cafe}, signed once by the owner</span>
          <span className="live" aria-hidden="true">
            <i />
            {clock}
          </span>
        </header>
        <MandateSentence mandate={mandate} rules={rules} edited={edited} lit={lit} bad={bad?.key} badLabel={bad?.label} onToken={onToken} />
        {editor ? (
          <div className="editor" style={{ left: editor.left, top: editor.top }} role="group" aria-label="Change this limit">
            <button type="button" aria-label="Less" onClick={() => nudge(editor.key, -1)}>
              −
            </button>
            <span aria-live="polite">{valueOf(editor.key)}</span>
            <button type="button" aria-label="More" onClick={() => nudge(editor.key, 1)}>
              +
            </button>
          </div>
        ) : null}
        <div className="attempt">
          {row ? <AttemptRow row={row} mandate={mandate} /> : null}
        </div>
        <footer className="m-foot">
          <span>{hint ?? `Click any word in the mandate to change it. Tonight’s ${night.length} carts re-check against it.`}</span>
          <span>tUSD8, prices per unit</span>
        </footer>
      </article>

      <div className="quiet">
        <section className="cell q" aria-label="Held tonight">
          <div className="q-head">
            <span>Held tonight</span>
            <span>not paid yet</span>
          </div>
          <div className="q-num">
            <span>{tusd(heldTotal)}</span>
            <small>tUSD8 held</small>
          </div>
          <div className="groups">
            {held.map(({ cart, v }) => (
              <div className="grp" key={cart.key}>
                <span>
                  {cart.supplierName.split(' ').slice(0, 2).join(' ')}
                  <b>{tusd(v.total)}</b>
                </span>
                <div className="discs" aria-hidden="true">
                  {Array.from({ length: Number(v.total / 10_000n) }, (_, i) => (
                    <i className="disc" key={i} style={{ animationDelay: `${40 + i * 26}ms` }} />
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="q-cap">Released to the supplier only as the delivery is counted in.</p>
        </section>
        <section className="cell q" aria-label="Refused tonight">
          <div className="q-head">
            <span>Refused tonight</span>
            <span>nothing held</span>
          </div>
          <div className="q-num">
            <span>{refused.length}</span>
            <small>{refused.length === 1 ? 'cart' : 'carts'}</small>
          </div>
          <div className="refs">
            {refused.length === 0 ? <p className="empty">None yet tonight.</p> : null}
            {refused.map(({ cart, v }) => (
              <div className="ref" key={cart.key}>
                <span className="t">{cart.time}</span>
                <span>
                  {cart.note === 'lookalike' ? `“${cart.supplierName}”` : cart.supplierName}, {v.short}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function AttemptRow({ row, mandate }: { row: Row; mandate: MandateView }) {
  const { cart, verdict: v, phase } = row;
  const l = cart.lines[0];
  const name = cart.note === 'lookalike' ? `“${cart.supplierName}”` : cart.supplierName;
  const ordered = cart.note === 'substitute' ? mandate.lines.find((x) => x.sku.split('-')[0] === l.sku.split('-')[0])?.item : undefined;
  const cls = `a-row${phase === 'enter' ? ' enter' : phase === 'leave-ok' ? ' leave-ok' : phase === 'leave-no' ? ' leave-no' : ''}`;
  return (
    <div className={cls}>
      <span className="a-time">{cart.time}</span>
      <span className="a-cart">
        Cart from {name}: {plural(l.qty, l.unitOne, l.unitMany)} of {l.item} at {price(l.unitPrice, 3)}{' '}
        <em>{ordered ? `(${ordered} were ordered)` : `= ${tusd(cart.total)}`}</em>
      </span>
      <span className={`chip${v ? (v.ok ? ' ok' : ' no') : ''}`}>
        {v ? (v.ok ? `Held ${tusd(v.total)}` : `Refused: ${v.short}`) : 'checking'}
      </span>
      <span className="a-why">
        {v ? (v.ok ? `Every word checks out. ${tusd(v.total)} held on Aevum, not paid.` : `${v.why} Nothing held.`) : ''}
      </span>
    </div>
  );
}
