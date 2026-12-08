'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TokenKey } from '@/lib/check';

export interface TokenFrame {
  lit: TokenKey[];
  bad?: TokenKey;
  badLabel?: string;
  /** only strike: keep what is lit and strike one token */
  strikeOnly?: boolean;
}

/**
 * Plays cart checks on the owner's sentence one after another: each frame lights the tokens a cart passes, then
 * strikes the one it breaks. Frames arrive faster than they play during a run, so they queue.
 */
export function useTokens() {
  const [lit, setLit] = useState<ReadonlySet<TokenKey>>(new Set());
  const [bad, setBad] = useState<{ key: TokenKey; label?: string }>();
  const queue = useRef<TokenFrame[]>([]);
  const busy = useRef(false);
  const alive = useRef(true);
  const reduced = useRef(false);

  useEffect(() => {
    reduced.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const work = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, reduced.current ? 0 : ms));
    while (alive.current && queue.current.length) {
      const f = queue.current.shift()!;
      if (f.strikeOnly) {
        if (f.bad) setBad({ key: f.bad, label: f.badLabel });
        await wait(1400);
        continue;
      }
      setBad(undefined);
      setLit(new Set());
      await wait(160);
      for (const k of f.lit) {
        setLit((prev) => new Set(prev).add(k));
        await wait(110);
      }
      if (f.bad) {
        await wait(120);
        setBad({ key: f.bad, label: f.badLabel });
      }
      await wait(queue.current.length ? 900 : 0);
    }
    busy.current = false;
  }, []);

  const push = useCallback(
    (f: TokenFrame) => {
      queue.current.push(f);
      void work();
    },
    [work],
  );

  const clear = useCallback(() => {
    queue.current = [];
    setLit(new Set());
    setBad(undefined);
  }, []);

  return { lit, bad, push, clear };
}
