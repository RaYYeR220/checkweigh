import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { amount } from '@/components/Statement';
import { Footer, SiteNav } from '@/components/Site';
import { world } from '@/lib/server/config';
import { supplierStatement, type SupplierStatement } from '@/lib/server/statement';
import { suppliers } from '@/lib/server/view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Checkweigh: supplier statements' };

export default function SuppliersPage() {
  const w = world();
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
            <h1>Supplier statements</h1>
            <p>
              What {w.fixture.cafe.name}’s agent held, paid and released with each supplier, read from{' '}
              {w.mode === 'live' ? 'QDay Aevum testnet' : 'a local fork of Aevum testnet'}. Each statement downloads as a CSV for
              reconciliation.
            </p>
          </div>
        </div>

        <Suspense
          fallback={
            <p className="fine stmt-wait" role="status">
              Reading every hold, count-in, capture and release from the chain…
            </p>
          }
        >
          <SupplierTable />
        </Suspense>
        <p className="fine stmt-foot">
          Amounts in tUSD8. Held is a payment seen; paid is final; what was not counted in went back to the café. Fill rate is what was
          paid for over what was ordered, averaged over closed orders.
        </p>
      </main>
      <Footer mode={w.mode} />
    </>
  );
}

/** Each supplier's totals, read from the chain: streamed in under the header. */
async function SupplierTable() {
  const list = suppliers();
  const statements = await Promise.all(
    list.map((s) =>
      supplierStatement(s).catch((err) => {
        console.error('[suppliers]', s.slug, err);
        return undefined;
      }),
    ),
  );
  const bySlug = new Map(statements.filter((s): s is SupplierStatement => Boolean(s)).map((s) => [s.supplier.slug, s]));
  return (
    <table className="stmt index">
      <thead>
        <tr>
          <th scope="col">Supplier</th>
          <th scope="col" className="num">
            Orders
          </th>
          <th scope="col" className="num">
            Held
          </th>
          <th scope="col" className="num">
            Paid
          </th>
          <th scope="col" className="num">
            Back to the café
          </th>
          <th scope="col" className="num">
            Fill rate
          </th>
          <th scope="col">
            <span className="sr-only">Statement</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {list.map((sup) => {
          const s = bySlug.get(sup.slug);
          const t = s?.totals;
          return (
            <tr key={sup.slug}>
              <td data-label="Supplier">
                <Link className="link" href={`/suppliers/${sup.slug}`}>
                  {sup.name}
                </Link>
                <small>
                  ERC-8004 #{sup.agentId}, {sup.onMandate ? 'on the café’s mandate' : 'not on the café’s mandate'}
                </small>
              </td>
              <td data-label="Orders" className="num">
                {t ? t.orders : '—'}
                {s ? null : <small>could not be read just now</small>}
              </td>
              <td data-label="Held" className="num">
                {t ? amount(t.held) : '—'}
              </td>
              <td data-label="Paid" className="num">
                {t ? amount(t.captured) : '—'}
              </td>
              <td data-label="Back to the café" className="num">
                {t ? amount(t.released) : '—'}
              </td>
              <td data-label="Fill rate" className="num">
                {t && t.averageFillRate !== null ? `${Math.round(t.averageFillRate)}%` : '—'}
              </td>
              <td className="go">
                <Link className="link" href={`/suppliers/${sup.slug}`} aria-label={`${sup.name} statement`}>
                  Statement
                </Link>
                <a className="link" href={`/api/suppliers/${sup.slug}/statement.csv`} download aria-label={`${sup.name} statement as CSV`}>
                  CSV
                </a>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
