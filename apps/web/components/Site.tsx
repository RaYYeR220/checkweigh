import Link from 'next/link';
import { REPO_URL } from '@/lib/site';

export function Brand() {
  return (
    <Link className="brand" href="/" aria-label="Checkweigh home">
      <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
        <line x1="1" y1="14" x2="19" y2="14" stroke="#17151c" strokeWidth="1" />
        <circle cx="6.5" cy="9" r="3.5" fill="none" stroke="#17151c" />
        <circle cx="13.5" cy="9" r="3.5" fill="#5b3df5" />
      </svg>
      Checkweigh
    </Link>
  );
}

export function SiteNav({ current }: { current: 'home' | 'app' | 'proof' | 'suppliers' }) {
  const links =
    current === 'home'
      ? [
          { href: '#how', label: 'How it works' },
          { href: '#traps', label: 'Trap Pack' },
          { href: '#developers', label: 'Developers' },
          { href: '/proof', label: 'Proof' },
        ]
      : [
          { href: '/', label: 'Overview' },
          { href: '/app', label: 'App', current: current === 'app' },
          { href: '/suppliers', label: 'Suppliers', current: current === 'suppliers' },
          { href: '/proof', label: 'Proof', current: current === 'proof' },
        ];
  return (
    <header className="wrap nav">
      <Brand />
      <nav aria-label="Main">
        <ul>
          {links.map((l) => (
            <li key={l.href}>
              <Link href={l.href} aria-current={'current' in l && l.current ? 'page' : undefined}>
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {current === 'app' ? (
        <a className="btn ghost sm" href={REPO_URL} target="_blank" rel="noreferrer">
          Source
        </a>
      ) : (
        <Link className="btn ghost sm" href="/app">
          Open the app
        </Link>
      )}
    </header>
  );
}

export function Footer({ mode }: { mode: 'live' | 'local' }) {
  return (
    <footer className="wrap">
      <div className="footer">
        <div>
          <p className="proofline">
            <i aria-hidden="true" />
            {mode === 'live' ? 'Live on QDay Aevum testnet' : 'Running against a local fork of QDay Aevum testnet'}
          </p>
          <small>
            Lantern Lane Café and its suppliers are simulated businesses run by this demo. Deliveries arrive on a demo
            clock and amounts are demo-scale tUSD8. Every hold, count-in, capture and release is a real transaction.
          </small>
        </div>
        <ul>
          <li>
            <Link className="link" href="/app">
              App
            </Link>
          </li>
          <li>
            <Link className="link" href="/proof">
              Proof
            </Link>
          </li>
          <li>
            <a className="link ext" href={REPO_URL} target="_blank" rel="noreferrer">
              Source
            </a>
          </li>
        </ul>
      </div>
    </footer>
  );
}
