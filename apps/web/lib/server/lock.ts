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
