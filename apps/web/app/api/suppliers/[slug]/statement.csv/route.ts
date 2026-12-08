import { statementCsv } from '@/lib/statement';
import { StatementReadError, supplierBySlug, supplierStatement, TOKEN_DECIMALS } from '@/lib/server/statement';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A supplier's statement as CSV, one row per order, amounts in tUSD8 base units: the stablecoin receipt fields a
 * supplier needs to reconcile holds, captures and releases against its own books.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supplier = supplierBySlug(slug);
  if (!supplier) return new Response(`No supplier "${slug}".\n`, { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  try {
    const s = await supplierStatement(supplier);
    const csv = statementCsv(s.orders, { chainId: s.chainId, token: s.token, decimals: TOKEN_DECIMALS });
    return new Response(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8; header=present',
        'content-disposition': `attachment; filename="${slug}-statement-${s.chainId}-to-block-${s.toBlock}.csv"`,
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[statement.csv]', err);
    const message = err instanceof StatementReadError ? err.message : 'Could not read the statement from QDay Aevum.';
    return new Response(`${message} The RPC may be busy; try again in a moment.\n`, {
      status: 502,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
}
