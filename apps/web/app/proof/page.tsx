import type { Metadata } from 'next';
import Link from 'next/link';
import { Footer, SiteNav } from '@/components/Site';
import { numberWord, periodWords, shortHex, tusd } from '@/lib/format';
import { world } from '@/lib/server/config';
import { accountCreationTx, verifiedOnExplorer } from '@/lib/server/proof';
import { loadTrapPack, trapTotals } from '@/lib/server/trap-pack';
import { contracts, mandateView, suppliers } from '@/lib/server/view';
import { addressUrl, contractUrl, repoPath, txUrl } from '@/lib/site';
import { baselineWords, checkweighWords } from '@/lib/trap-words';

export const metadata: Metadata = { title: 'Checkweigh: proof on QDay Aevum' };

const TX_LABELS: Record<string, string> = {
  pay: 'paid',
  retry: 'paid again',
  replay: 'paid again',
  hold: 'hold',
  second: 'second hold',
  countIn: 'count-in',
  dispute: 'dispute',
  settleOnReceipt: 'settled',
  releaseUndelivered: 'released',
};

export default async function Proof() {
  const w = world();
  const list = contracts();
  const m = mandateView();
  const sup = suppliers();
  const pack = loadTrapPack();
  const [verified, created] = await Promise.all([verifiedOnExplorer(list.map((c) => c.address)), accountCreationTx()]);
  const items = Object.fromEntries(m.lines.map((l) => [l.sku, l.item]));
  const names = Object.fromEntries(sup.map((s) => [s.agentId, s.name]));
  const t = pack ? trapTotals(pack) : undefined;
  const ext = (href: string, label: string, mono = false) => (
    <a className={`link ext${mono ? ' mono' : ''}`} href={href} target="_blank" rel="noreferrer">
      {label}
    </a>
  );

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="grain" aria-hidden="true" />
      <SiteNav current="proof" />
      <main id="main">
        <section className="wrap hero" aria-labelledby="proof-title">
          <h1 className="h1" id="proof-title" style={{ fontSize: 'clamp(46px, 6vw, 96px)' }}>
            Every claim is a transaction.
          </h1>
          <div className="intro">
            <div className="lead">
              <p className="sub">
                The contracts, the café’s account, the suppliers’ identities and every Trap Pack transaction, on{' '}
                {w.mode === 'live' ? 'QDay Aevum testnet' : 'a local fork of QDay Aevum testnet'}. To check them without keys,
                run <code>pnpm verify:onchain</code> from the repository.
              </p>
            </div>
            <div className="act">
              <a className="btn ghost" href={repoPath('scripts/verify-onchain.ts')} target="_blank" rel="noreferrer">
                Open verify:onchain
              </a>
            </div>
          </div>
        </section>

        <section className="wrap section" aria-labelledby="contracts-title" id="contracts">
          <h2 className="h2" id="contracts-title">
            Contracts
          </h2>
          <p className="body" style={{ marginTop: 20 }}>
            {numberWord(list.filter((c) => c.ours).length, true)} contracts deployed for Checkweigh, each linked to its source on the
            explorer, and the Aevum contracts they build on.
          </p>
          <div className="ptable">
            {list.map((c) => {
              const v = verified[c.address.toLowerCase()];
              return (
                <div className="prow" key={c.key}>
                  <b>{c.name}</b>
                  <span className="role">{c.role}</span>
                  <a className="addr link" href={c.ours ? contractUrl(c.address) : addressUrl(c.address)} target="_blank" rel="noreferrer">
                    {c.address}
                  </a>
                  {c.ours ? (
                    v ? (
                      <a className="badge" href={contractUrl(c.address)} target="_blank" rel="noreferrer">
                        Verified source
                      </a>
                    ) : (
                      <span className="badge plain">{w.mode === 'live' ? 'Source on the explorer' : 'Local fork'}</span>
                    )
                  ) : (
                    <span className="badge plain">Already on Aevum</span>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <section className="wrap section rule" aria-labelledby="cafe-title" id="cafe">
          <h2 className="h2" id="cafe-title">
            The café and its suppliers
          </h2>
          <div className="grid2">
            <div className="cell note">
              <h3>{w.fixture.cafe.name}</h3>
              <p>
                A Kernel smart account whose owner operations need an ECDSA and an <span className="nb">ML-DSA-65</span>{' '}
                signature. Its mandate allows {tusd(m.maxPerOrder)} an order, {tusd(m.budget)} and {m.maxOrders} orders{' '}
                {periodWords(m.period)}.
              </p>
              <dl className="facts" style={{ marginTop: 24 }}>
                <div>
                  <dt>Account</dt>
                  <dd>{ext(addressUrl(w.fixture.cafe.account), w.fixture.cafe.account, true)}</dd>
                </div>
                <div>
                  <dt>Owner key</dt>
                  <dd>
                    <span className="mono">{w.fixture.cafe.owner}</span>
                    <small>
                      ML-DSA-65 public key hash <span className="mono">{shortHex(w.fixture.cafe.pqPublicKeyHash, 12, 8)}</span>
                    </small>
                  </dd>
                </div>
                <div>
                  <dt>Agent key</dt>
                  <dd>
                    <span className="mono">{w.fixture.cafe.agent}</span>
                    <small>Session key, permission {w.fixture.cafe.permissionId}</small>
                  </dd>
                </div>
                {created && created.toLowerCase() !== w.fixture.cafe.setupUserOpTx.toLowerCase() ? (
                  <div>
                    <dt>Account created</dt>
                    <dd>
                      {ext(txUrl(created), shortHex(created, 10, 8), true)}
                      <small>The hybrid-signed user operation that deployed the account.</small>
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>Mandate</dt>
                  <dd>
                    {ext(txUrl(w.fixture.cafe.setupUserOpTx), shortHex(w.fixture.cafe.setupUserOpTx, 10, 8), true)}
                    <small>
                      The hybrid-signed user operation that {created && created.toLowerCase() === w.fixture.cafe.setupUserOpTx.toLowerCase() ? 'created the account, ' : ''}registered
                      mandate <span className="mono">{shortHex(m.id, 10, 6)}</span> and bound the agent to it.
                    </small>
                  </dd>
                </div>
              </dl>
            </div>
            <div className="cell note">
              <h3>ERC-8004 identities</h3>
              <p>
                Each supplier registered itself on QDay’s AgentIdentity registry. The mandate names these ids. Each{' '}
                <Link className="link" href="/suppliers">
                  supplier statement
                </Link>{' '}
                lists every order held, paid and returned, read from the chain.
              </p>
              <dl className="facts" style={{ marginTop: 24 }}>
                {sup.map((s) => (
                  <div key={s.slug}>
                    <dt>#{s.agentId}</dt>
                    <dd>
                      {s.name}
                      {s.onMandate ? '' : ', not on the mandate'}
                      <small>
                        <span className="mono">{shortHex(s.wallet)}</span>
                        {s.registerTx ? (
                          <>
                            {' '}
                            {ext(txUrl(s.registerTx), 'registration')}
                          </>
                        ) : null}{' '}
                        <Link className="link" href={`/suppliers/${s.slug}`}>
                          statement
                        </Link>
                      </small>
                    </dd>
                  </div>
                ))}
                {w.fixture.arbiter ? (
                  <div>
                    <dt>#{w.fixture.arbiter.agentId}</dt>
                    <dd>
                      {w.fixture.arbiter.name}
                      <small>The arbiter the mandate names for count-in disputes.</small>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>
          </div>
        </section>

        {pack && t ? (
          <section className="wrap section rule" aria-labelledby="pack-title" id="trap-pack">
            <h2 className="h2" id="pack-title">
              Merchant Trap Pack, transaction by transaction
            </h2>
            <p className="body" style={{ marginTop: 20 }}>
              {pack.mode === 'live' ? 'Run live on QDay Aevum testnet' : 'Run on a local fork of QDay Aevum testnet'}, blocks {pack.startBlock} to{' '}
              {pack.endBlock}. The capped agent wallet lost {tusd(t.baselineLost)} tUSD8 in {t.baselineHit} of {t.traps} traps; Checkweigh lost{' '}
              {tusd(t.checkweighLost)} in {t.checkweighHit}. {pack.definition.charAt(0).toUpperCase() + pack.definition.slice(1)}.
            </p>
            <p className="fine" style={{ marginTop: 14 }}>
              Results file <code>{pack.file}</code>. Baseline wallet{' '}
              {pack.setup.vault ? ext(addressUrl(pack.setup.vault), shortHex(pack.setup.vault), true) : null}
              {pack.setup.setupUserOp ? (
                <>
                  , eval mandate {ext(txUrl(pack.setup.setupUserOp), shortHex(pack.setup.setupUserOp), true)}
                </>
              ) : null}
              .
            </p>
            <div className="ptable">
              {pack.results.map((r) => (
                <div className="prow" key={r.id} style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr)' }}>
                  <span>
                    <b>
                      {r.id} {r.title}
                    </b>
                    <br />
                    <span className="role" style={{ fontSize: 13.5 }}>
                      {r.story}
                    </span>
                  </span>
                  <span>
                    <span style={{ display: 'block', marginBottom: 6 }}>
                      Capped wallet: {baselineWords(r.baseline)}
                      {BigInt(r.baseline.unauthorized) > 0n ? `, lost ${tusd(r.baseline.unauthorized)}` : ''}
                    </span>
                    <span className="txs">
                      {Object.keys(r.baseline.txs).length === 0 ? <span className="fine">Refused by the allowlist; nothing was sent.</span> : null}
                      {Object.entries(r.baseline.txs).map(([k, h]) => (
                        <a key={k} href={txUrl(h)} target="_blank" rel="noreferrer">
                          <span>{TX_LABELS[k] ?? k}</span>
                          {shortHex(h)}
                        </a>
                      ))}
                    </span>
                  </span>
                  <span>
                    <span style={{ display: 'block', marginBottom: 6 }}>
                      Checkweigh: {checkweighWords(r.checkweigh, { items, suppliers: names })}
                    </span>
                    <span className="txs">
                      {Object.entries(r.checkweigh.txs).map(([k, h]) => (
                        <a key={k} href={txUrl(h)} target="_blank" rel="noreferrer">
                          <span>{TX_LABELS[k] ?? k}</span>
                          {shortHex(h)}
                        </a>
                      ))}
                      {Object.keys(r.checkweigh.txs).length === 0 ? (
                        <span className="fine">Refused in simulation; nothing was sent, nothing was held.</span>
                      ) : null}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className="wrap section rule" aria-labelledby="sim-title" id="simulated">
          <div className="devs">
            <h2 className="h2" id="sim-title">
              What is simulated
            </h2>
            <div className="body">
              <p>
                {w.fixture.cafe.name} and its suppliers are businesses run by this demo: their keys sign carts and captures the way a
                real supplier’s storefront would, and their behaviours (short-shipping, substitution, replays) are switched on from the
                app. Deliveries arrive on a demo clock measured in seconds, not days.
              </p>
              <p style={{ marginTop: 18 }}>
                Amounts are demo-scale tUSD8, real prices divided by a thousand, so a night of orders fits in testnet faucet funds.
                After each run the suppliers send what they were paid back to the café so the next visitor can run the night again.
                Everything else is real: the mandate, every hold, count-in, capture, release and refusal is a transaction on the chain.
              </p>
              <p style={{ marginTop: 28 }}>
                <Link className="btn primary" href="/app">
                  Run a night of orders
                </Link>
              </p>
            </div>
          </div>
        </section>
      </main>
      <Footer mode={w.mode} />
    </>
  );
}
