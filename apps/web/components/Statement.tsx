import { price, shortHex } from '@/lib/format';
import { txUrl } from '@/lib/site';
import { STATUS_WORDS, type OrderStatus } from '@/lib/statement';

/** tUSD8 base units for a statement: never rounds a figure away (0.264 stays 0.264). */
export const amount = (v: bigint | null | undefined) => (v === null || v === undefined ? '—' : price(v, 2));

const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const dayOf = (t: number | null) => (t === null ? '—' : DAY.format(new Date(t * 1000)));
export const clockOf = (t: number | null) => (t === null ? '' : `${CLOCK.format(new Date(t * 1000))} UTC`);

export function StatusLabel({ status }: { status: OrderStatus }) {
  return <span className={`state ${status.replace('_', '-')}`}>{STATUS_WORDS[status]}</span>;
}

/** A transaction on the explorer, with what it did: "capture 0x2f08ba…0d1e". */
export function TxLink({ hash, label, explorer }: { hash: string; label: string; explorer?: string }) {
  return (
    <a className="txl" href={txUrl(hash, explorer)} target="_blank" rel="noreferrer" aria-label={`${label} transaction ${hash}`}>
      <span>{label}</span>
      {shortHex(hash, 8, 4)}
    </a>
  );
}
