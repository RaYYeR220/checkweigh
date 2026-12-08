import { liveState } from '@/lib/server/state';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The café, its mandate and recent holds, read from chain. The chain is the only record this app keeps. */
export async function GET(req: Request) {
  const fresh = new URL(req.url).searchParams.has('fresh');
  try {
    return Response.json(await liveState(fresh), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    console.error('[state]', err);
    return Response.json(
      { error: 'Could not read the café from QDay Aevum. The RPC may be busy; try again in a moment.' },
      { status: 502 },
    );
  }
}
