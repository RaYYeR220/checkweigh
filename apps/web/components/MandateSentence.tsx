import { Fragment, type ReactNode } from 'react';
import { tok, type Rules, type TokenKey } from '@/lib/check';
import { periodWords, plural, price, tusd } from '@/lib/format';
import type { MandateView } from '@/lib/types';

export interface SentenceState {
  lit?: ReadonlySet<TokenKey>;
  bad?: TokenKey;
  badLabel?: string;
}

interface Props extends SentenceState {
  mandate: MandateView;
  /** edited values to show instead of the signed ones (landing only) */
  rules?: Rules;
  edited?: ReadonlySet<TokenKey>;
  /** makes every token a button */
  onToken?: (key: TokenKey, el: HTMLElement) => void;
  id?: string;
  className?: string;
}

/** The owner's mandate written as one sentence, each limit a token a cart can pass or break. */
export function MandateSentence({ mandate: m, rules, edited, onToken, lit, bad, badLabel, id, className }: Props) {
  const qtyOf = (sku: string, maxQty: number) => rules?.qty[sku] ?? maxQty;
  const priceOf = (sku: string, maxUnitPrice: string) => rules?.price[sku] ?? BigInt(maxUnitPrice);

  const t = (k: TokenKey, label: string, children: ReactNode, fixed = false) => {
    const off =
      (k.startsWith('sup:') && rules?.suppliers[k.slice(4)] === false) || (k.startsWith('item:') && rules?.items[k.slice(5)] === false);
    const cls = ['tok', lit?.has(k) ? 'on' : '', bad === k ? 'bad' : '', off ? 'off' : '', edited?.has(k) ? 'edited' : '', fixed ? 'fixed' : '']
      .filter(Boolean)
      .join(' ');
    const inner = (
      <>
        {children}
        {bad === k && badLabel ? <span className="sr-only">, refused: {badLabel}</span> : null}
      </>
    );
    if (onToken && !fixed) {
      return (
        <button type="button" key={k} className={cls} data-k={k} aria-label={label} onClick={(e) => onToken(k, e.currentTarget)}>
          {inner}
        </button>
      );
    }
    return (
      <span key={k} className={cls} data-k={k}>
        {inner}
      </span>
    );
  };

  const n = m.payees.length;
  const perOrder = rules?.perOrder ?? BigInt(m.maxPerOrder);
  const budget = rules?.budget ?? BigInt(m.budget);
  const orders = rules?.maxOrders ?? m.maxOrders;
  return (
    <p className={`sentence ${className ?? ''}`} id={id}>
      Buy only from{' '}
      {m.payees.map((p, i) => (
        <Fragment key={p.agentId}>
          {i === 0 ? '' : i === n - 1 ? ' and ' : ', '}
          {t(tok.sup(p.agentId), `${p.name}, an allowed supplier. Toggle it.`, p.name)}
        </Fragment>
      ))}
      : up to{' '}
      {m.lines.map((l, i) => {
        const q = qtyOf(l.sku, l.maxQty);
        const each = price(priceOf(l.sku, l.maxUnitPrice), 3);
        return (
          <Fragment key={l.sku}>
            {i === 0 ? '' : ', '}
            {t(tok.qty(l.sku), `At most ${q} ${l.unitMany} of ${l.item}. Change it.`, plural(q, l.unitOne, l.unitMany))} of{' '}
            {t(tok.item(l.sku), `${l.item}, an allowed item. Toggle it.`, l.item)} at{' '}
            {t(tok.price(l.sku), `At most ${each} tUSD8 each. Change it.`, each)}
          </Fragment>
        );
      })}
      . Never more than {t(tok.order, `At most ${tusd(perOrder)} tUSD8 an order. Change it.`, tusd(perOrder))} an order,{' '}
      {t(tok.budget, `A budget of ${tusd(budget)} tUSD8 ${periodWords(m.period)}. Change it.`, tusd(budget))} or{' '}
      {t(tok.count, `At most ${orders} orders ${periodWords(m.period)}. Change it.`, plural(orders, 'order'))} {periodWords(m.period)}, for{' '}
      {t(tok.exp, `The mandate lasts ${m.days} days`, plural(m.days, 'day'), true)}.
    </p>
  );
}
