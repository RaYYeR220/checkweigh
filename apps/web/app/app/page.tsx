import type { Metadata } from 'next';
import { SCRIPTED_PLAN } from '@checkweigh/agent';
import { AppConsole, type StandingLine } from '@/components/app/AppConsole';
import { Footer, SiteNav } from '@/components/Site';
import { plural, price } from '@/lib/format';
import { world } from '@/lib/server/config';
import { heroNight, staticWorld } from '@/lib/server/view';

export const metadata: Metadata = { title: 'Checkweigh: tonight at the café' };

export default function AppPage() {
  const w = world();
  const sw = staticWorld();
  // the standing order, priced from each supplier's catalog
  const night = heroNight();
  const standing: StandingLine[] = SCRIPTED_PLAN.lines.map((l) => {
    const c = night.find((x) => x.supplier === l.supplier);
    const line = c?.lines[0];
    return {
      supplier: l.supplier,
      text: line ? `${plural(line.qty, line.unitOne, line.unitMany)} of ${line.item} at ${price(line.unitPrice, 3)}` : `${l.qty} × ${l.sku}`,
    };
  });
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="grain" aria-hidden="true" />
      <SiteNav current="app" />
      <main id="main" className="wrap wide">
        <AppConsole world={sw} standing={standing} />
      </main>
      <Footer mode={w.mode} />
    </>
  );
}
