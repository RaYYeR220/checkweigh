import { missingKeys } from '@/lib/server/config';
import { busyResponse, rateLimited, tryLock } from '@/lib/server/lock';
import { runSandbox, SANDBOX_ACTIONS, type SandboxAction } from '@/lib/server/sandbox';
import { sseResponse } from '@/lib/server/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * "Be the supplier": each action is a real attempt on QDay Aevum by one of the simulated suppliers, streamed step
 * by step with the transaction that refused it or settled it.
 */
export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (!SANDBOX_ACTIONS.includes(action as SandboxAction)) {
    return Response.json({ error: `Unknown action "${action}". Try one of: ${SANDBOX_ACTIONS.join(', ')}.` }, { status: 404 });
  }
  const missing = missingKeys();
  if (missing.length) {
    return Response.json(
      { error: `This server cannot sign for the suppliers: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set.` },
      { status: 503 },
    );
  }
  const limited = rateLimited(req);
  if (limited) return limited;
  const release = tryLock('a supplier test');
  if (typeof release !== 'function') return busyResponse(release.busy);
  return sseResponse(async (send) => {
    try {
      await runSandbox(action as SandboxAction, send);
    } finally {
      release();
    }
  });
}
