import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { amount, clockOf, dayOf, StatusLabel, TxLink } from '@/components/Statement';
import { Footer, SiteNav } from '@/components/Site';
import { plural, price, shortHex } from '@/lib/format';
import { addressUrl, txUrl } from '@/lib/site';
import type { StatementOrder } from '@/lib/statement';
import { world } from '@/lib/server/config';
import { StatementReadError, supplierBySlug, supplierStatement, type SupplierStatement } from '@/lib/server/statement';
import type { SupplierView } from '@/lib/types';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const s = supplierBySlug((await params).slug);
  return { title: s ? `Checkweigh: ${s.name} statement` : 'Checkweigh: supplier statement' };
}

export default async function SupplierStatementPage({ params }: Props) {
  const { slug } = await params;
  const supplier = supplierBySlug(slug);
  if (!supplier) notFound();
  const w = world();
  const cafe = w.fixture.cafe;
  const csv = `/api/suppliers/${slug}/statement.csv`;
  const startBlock = w.deployment.startBlock;

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="grain" aria-hidden="true" />
      <SiteNav current="suppliers" />
      <main id="main" className="wrap">
        <div className="apphead stmt-head">
          <div>
            <p className="crumb">
              <Link className="link" href="/suppliers">
                Supplier statements
              </Link>
            </p>
            <h1>{supplier.name}</h1>
            <p>
              {supplier.onMandate
                ? `Every order ${cafe.name}’s agent placed with ${supplier.name}: what was held when the order went in, what the café counted in, what ${supplier.name} was paid and what went back to the café.`
                : `${supplier.name} is not on ${cafe.name}’s mandate, so a cart from it can never become a hold. Anything ever held for this wallet would be listed here.`}
            </p>
          </div>
          <div className="stmt-act">
            <a className="btn ghost sm" href={csv} download>
              Download CSV
            </a>
          </div>
        </div>

        <dl className="stmt-meta">
          <div>
            <dt>Identity</dt>
            <dd>
              ERC-8004 #{supplier.agentId}
              {supplier.registerTx ? (
                <small>
                  <a className="link ext" href={txUrl(supplier.registerTx)} target="_blank" rel="noreferrer">
                    Registration
                  </a>
                </small>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>Wallet</dt>
            <dd>
              <a className="link mono" href={addressUrl(supplier.wallet)} target="_blank" rel="noreferrer">
                {shortHex(supplier.wallet, 10, 8)}
              </a>
              <small>Receives every capture</small>
            </dd>
          </div>
          <div>
            <dt>Mandate</dt>
            <dd>
              {supplier.onMandate ? 'On the café’s mandate' : 'Not on the café’s mandate'}
              <small>{supplier.description}</small>
            </dd>
          </div>
          <div>
            <dt>Read from</dt>
            <dd>
              {w.mode === 'live' ? 'QDay Aevum testnet' : 'A local fork of Aevum testnet'}
              <small>{startBlock !== undefined ? `Since block ${startBlock.toLocaleString('en-US')}` : 'Recent blocks'}</small>
            </dd>
          </div>
        </dl>

        <Suspense
          fallback={
            <p className="fine stmt-wait" role="status">
              Reading every hold, count-in, capture and release for {supplier.name} from the chain…
            </p>
          }
        >
          <Statement supplier={supplier} csv={csv} />
        </Suspense>
      </main>
      <Footer mode={w.mode} />
    </>
  );
}

/** The part read from the chain: streamed in under the supplier's header. */
async function Statement({ supplier, csv }: { supplier: SupplierView; csv: string }) {
  const w = world();
  const cafe = w.fixture.cafe;
  let s: SupplierStatement | undefined;
  let error: string | undefined;
  try {
    s = await supplierStatement(supplier);
  } catch (err) {
    console.error('[supplier statement]', err);
    error = err instanceof StatementReadError ? err.message : 'Could not read the statement from QDay Aevum.';
  }
  const t = s?.totals;
  const net = t ? t.captured - t.fee : 0n;
  return (
    <>
      {error ? (
        <p className="notice warn" role="status" style={{ marginTop: 40 }}>
          <b>Could not read this statement from the chain.</b> {error} The RPC may be busy.{' '}
          <Link className="link" href={`/suppliers/${supplier.slug}`}>
            Try again
          </Link>
        </p>
      ) : null}
      {s?.stale ? (
        <p className="notice" role="status" style={{ marginTop: 40 }}>
          {s.stale}
        </p>
      ) : null}

      {s && t ? (
        <>
          <dl className="totals five stmt-totals" aria-label="Totals">
            <div>
              <dt>Orders</dt>
              <dd>
                {t.orders}
                <small>{t.orders === 0 ? 'nothing held' : t.closed === t.orders ? 'all closed' : `${t.closed} closed, ${t.orders - t.closed} open`}</small>
              </dd>
            </div>
            <div>
              <dt>Held</dt>
              <dd>
                {amount(t.held)}
                <small>payment seen</small>
              </dd>
            </div>
            <div>
              <dt>Paid</dt>
              <dd>
                {amount(t.captured)}
                <small>payment final</small>
              </dd>
            </div>
            <div>
              <dt>Back to the café</dt>
              <dd>
                {amount(t.released)}
                <small>released from holds</small>
              </dd>
            </div>
            <div>
              <dt>Average fill rate</dt>
              <dd>
                {t.averageFillRate === null ? '—' : `${Math.round(t.averageFillRate)}%`}
                <small>{t.closed ? `over ${plural(t.closed, 'closed order')}` : 'no order closed yet'}</small>
              </dd>
            </div>
          </dl>
          {t.orders > 0 ? (
            <p className="fine stmt-note">
              Amounts in tUSD8.{' '}
              {t.captured > 0n
                ? `Of the ${amount(t.captured)} paid, ${price(net, 2)} reached ${supplier.name}${t.fee > 0n ? ` and ${price(t.fee, 2)} was the Checkweigh fee` : ''}.`
                : t.released > 0n
                  ? `Nothing was paid: ${t.released === t.held ? 'every hold' : `${amount(t.released)}`} went back to the café.`
                  : 'Nothing has been paid yet.'}
              {t.outstanding > 0n ? ` ${amount(t.outstanding)} is still held for open orders.` : ''}
            </p>
          ) : null}

          <section className="stmt-orders" aria-labelledby="orders-title">
            <div className="stmt-orders-head">
              <h2 className="h2" id="orders-title">
                Orders
              </h2>
              <p className="fine">Newest first. Each order links to the transactions that moved it.</p>
            </div>
            {s.orders.length === 0 ? (
              <p className="body stmt-empty">
                {supplier.onMandate
                  ? `No holds for ${supplier.name} yet. Run a night of orders in the app to place some.`
                  : `No holds, ever. Every cart ${supplier.name} offered was refused before any money moved.`}
              </p>
            ) : (
              <table className="stmt">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Order</th>
                    <th scope="col" className="num">
                      Held
                    </th>
                    <th scope="col" className="num">
                      Counted in
                    </th>
                    <th scope="col" className="num">
                      Paid
                    </th>
                    <th scope="col" className="num">
                      Back to the café
                    </th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {s.orders.map((o) => (
                    <OrderRow key={o.orderId} o={o} cafe={cafe.account} />
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <p className="fine stmt-foot">
            Read from the CheckweighOperator, GoodsReceipt and MandateRegistry logs on{' '}
            {w.mode === 'live' ? 'QDay Aevum testnet' : 'a local fork of Aevum testnet'}, blocks {s.fromBlock.toLocaleString('en-US')} to{' '}
            {s.toBlock.toLocaleString('en-US')}.{t.closed ? ` Each closed order also wrote its fill rate to ${supplier.name}’s ERC-8004 reputation.` : ''} The{' '}
            <a className="link" href={csv} download>
              CSV
            </a>{' '}
            has the same orders, oldest first, in base units (6 decimals) with every transaction, block and log index.
          </p>
        </>
      ) : null}
    </>
  );
}

function OrderRow({ o, cafe }: { o: StatementOrder; cafe: string }) {
  const open = !o.closed;
  return (
    <tr>
      <td data-label="Date">
        {dayOf(o.hold.time)}
        <small>{clockOf(o.hold.time)}</small>
      </td>
      <td data-label="Order">
        <a
          className="link mono"
          href={txUrl(o.hold.tx)}
          target="_blank"
          rel="noreferrer"
          title={`Order ${o.orderId}: the hold transaction`}
          aria-label={`Order ${o.orderId}, hold transaction`}
        >
          {shortHex(o.orderId, 10, 6)}
        </a>
        {o.orderRef ? <small className="mono">{o.orderRef}</small> : null}
        {o.payer.toLowerCase() === cafe.toLowerCase() ? null : <small>from {shortHex(o.payer)}</small>}
      </td>
      <td data-label="Held" className="num">
        {amount(o.held)}
      </td>
      <td data-label="Counted in" className="num">
        {o.countedIn !== null ? (
          <>
            {amount(o.countedIn)}
            <small>{o.countedComplete ? 'all of it' : 'short'}</small>
            {o.receipt ? (
              <small>
                <TxLink hash={o.receipt.tx} label="count-in" />
              </small>
            ) : null}
          </>
        ) : o.dispute ? (
          <>
            <span className="muted">Nothing</span>
            <small>{o.disputeReason ?? 'disputed'}</small>
            <small>
              <TxLink hash={o.dispute.tx} label="dispute" />
            </small>
          </>
        ) : (
          <span className="muted">Not yet</span>
        )}
      </td>
      <td data-label="Paid" className="num">
        {o.captured > 0n ? (
          <>
            {amount(o.captured)}
            {o.fee > 0n ? <small>fee {price(o.fee, 2)}</small> : null}
            {o.capture ? (
              <small>
                <TxLink hash={o.capture.tx} label="capture" />
              </small>
            ) : null}
          </>
        ) : (
          <span className="muted">{open ? 'Not yet' : amount(0n)}</span>
        )}
      </td>
      <td data-label="Back to the café" className="num">
        {o.released > 0n ? (
          <>
            {amount(o.released)}
            {o.release ? (
              <small>
                <TxLink hash={o.release.tx} label="release" />
              </small>
            ) : null}
          </>
        ) : open ? (
          <>
            <span className="muted">Not yet</span>
            {o.outstanding > 0n ? <small>{amount(o.outstanding)} still held</small> : null}
          </>
        ) : (
          <span className="muted">{amount(0n)}</span>
        )}
      </td>
      <td data-label="Status">
        <StatusLabel status={o.status} />
        {o.fillRate !== null ? <small>fill rate {o.fillRate}%</small> : null}
      </td>
    </tr>
  );
}
