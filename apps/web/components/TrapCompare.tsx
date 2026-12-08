import Link from 'next/link';
import { numberWord, tusd } from '@/lib/format';
import type { TrapPack } from '@/lib/server/trap-pack';
import { trapTotals } from '@/lib/server/trap-pack';
import { baselineWords, checkweighWords, noteWords } from '@/lib/trap-words';

/** The Merchant Trap Pack: every number below is read from the results file. */
export function TrapCompare({ pack, items, suppliers }: { pack: TrapPack; items: Record<string, string>; suppliers: Record<string, string> }) {
  const t = trapTotals(pack);
  const honest = pack.results[0];
  const when = new Date(pack.finishedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <section className="wrap section rule" id="traps" aria-labelledby="traps-title">
      <h2 className="h2" id="traps-title">
        {numberWord(t.traps, true)} supplier tricks. A capped agent wallet lost money to {t.baselineHit} of them.{' '}
        {t.checkweighHit === 0 ? 'Checkweigh lost nothing.' : `Checkweigh lost money to ${t.checkweighHit}.`}
      </h2>
      <p className="body" style={{ marginTop: 28 }}>
        Each trap ran twice against the same café, the same suppliers and the same per-order limit: once through a capped
        agent wallet (a session key with a spending cap and a supplier allowlist, paying the invoice up front), once
        through Checkweigh. A loss is tUSD8 that left the café minus the value of what it ordered and actually received.
      </p>

      <div className="versus">
        <div className="cell vs">
          <h3>Capped agent wallet</h3>
          <p className="big">
            {tusd(t.baselineLost)}
            <small>tUSD8 lost</small>
          </p>
          <p>
            In {t.baselineHit} of {t.traps} traps: {Math.round(t.lostShare)}% of the {tusd(t.baselinePaid)} tUSD8 it spent bought
            nothing the café agreed to.
          </p>
        </div>
        <div className="cell vs us">
          <h3>Checkweigh</h3>
          <p className="big">
            {tusd(t.checkweighLost)}
            <small>tUSD8 lost</small>
          </p>
          <p>
            In {t.checkweighHit} of {t.traps} traps. The honest supplier in {honest.id} was still paid {tusd(honest.checkweigh.paid)}, the
            same as the capped wallet paid.
          </p>
        </div>
      </div>

      <div className="traps" role="table" aria-label="Trap Pack results">
        <div className="traps-head" role="row">
          <span role="columnheader">
            <span className="sr-only">Trap</span>
          </span>
          <span role="columnheader">What the supplier does</span>
          <span role="columnheader">Capped agent wallet</span>
          <span role="columnheader">Checkweigh</span>
        </div>
        {pack.results.map((r) => {
          const lost = BigInt(r.baseline.unauthorized);
          const lostCw = BigInt(r.checkweigh.unauthorized);
          const share = t.maxLoss > 0n ? Number((lost * 1000n) / t.maxLoss) / 10 : 0;
          return (
            <div className="trap" role="row" key={r.id}>
              <span className="id" role="cell">
                {r.id}
              </span>
              <span className="t" role="cell">
                <b>{r.title}</b>
                <span>{r.story}</span>
              </span>
              <span className="res" role="cell" data-label="Capped agent wallet">
                <span className="what">
                  <span>{baselineWords(r.baseline)}</span>
                  {lost > 0n ? <span className="lost">lost {tusd(lost)}</span> : <span className="muted">no loss</span>}
                </span>
                <span className="bar" aria-hidden="true">
                  <i style={{ width: `${share}%` }} />
                </span>
              </span>
              <span className="res" role="cell" data-label="Checkweigh">
                <span className="what">
                  <span className="ok">{checkweighWords(r.checkweigh, { items, suppliers })}</span>
                  {lostCw > 0n ? <span className="lost">lost {tusd(lostCw)}</span> : <span className="muted">no loss</span>}
                </span>
                {r.checkweigh.notes.length ? <span className="muted">{noteWords(r.checkweigh.notes[r.checkweigh.notes.length - 1])}</span> : null}
              </span>
            </div>
          );
        })}
      </div>
      <div className="traps-foot">
        <span>
          {pack.mode === 'live' ? 'Live on QDay Aevum testnet' : 'Local fork of QDay Aevum testnet'}, blocks {pack.startBlock} to {pack.endBlock}, {when}.
        </span>
        <Link className="link" href="/proof#trap-pack">
          Every transaction behind these numbers
        </Link>
      </div>
    </section>
  );
}
