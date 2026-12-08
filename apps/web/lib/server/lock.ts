import 'server-only';

/**
 * One run at a time per server process: the café has one account and one agent key, and a night, a sandbox
 * attempt and the recycle step all move its money. A second visitor is told to wait instead of racing the first.
 */
let holder: { what: string; since: number } | undefined;
const STALE_MS = 6 * 60_000;

export function tryLock(what: string): (() => void) | { busy: string; since: number } {
  if (holder && Date.now() - holder.since < STALE_MS) return { busy: holder.what, since: holder.since };
  const mine = { what, since: Date.now() };
  holder = mine;
  return () => {
    if (holder === mine) holder = undefined;
  };
}

export const busyResponse = (busy: string) =>
  Response.json(
    { error: `The café is busy with ${busy} for another visitor. It usually takes about a minute; try again shortly.` },
    { status: 409 },
  );

/**
 * Best-effort per-visitor limit for the routes that spend the demo's gas: a few runs per visitor per ten minutes.
 * (Per process; the mandate's own budget and order limits are the hard bound on the café's money.)
 */
const WINDOW_MS = 10 * 60_000;
const MAX_RUNS = 8;
const seen = new Map<string, number[]>();

export function rateLimited(req: Request): Response | undefined {
  const ip = (req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip') ?? 'local').split(',')[0].trim();
  const now = Date.now();
  const recent = (seen.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_RUNS) {
    return Response.json(
      { error: 'That is a lot of runs from one visitor. The demo pays real testnet gas; please try again in a few minutes.' },
      { status: 429 },
    );
  }
  recent.push(now);
  seen.set(ip, recent);
  if (seen.size > 5_000) seen.clear();
  return undefined;
}
