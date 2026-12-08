import Link from 'next/link';
import { SCRIPTED_PLAN } from '@checkweigh/agent';
import { HeroMandate } from '@/components/HeroMandate';
import { Footer, SiteNav } from '@/components/Site';
import { TrapCompare } from '@/components/TrapCompare';
import { numberWord, periodWords, tusd } from '@/lib/format';
import { world } from '@/lib/server/config';
import { loadTrapPack } from '@/lib/server/trap-pack';
import { heroNight, itemWords, mandateView, suppliers } from '@/lib/server/view';
import { REPO_URL, addressUrl, contractUrl, repoPath } from '@/lib/site';

export default function Landing() {
  const w = world();
  const m = mandateView();
  const night = heroNight();
  const pack = loadTrapPack();
  const sup = suppliers();
  const d = w.deployment;
  const items = Object.fromEntries(m.lines.map((l) => [l.sku, l.item]));
  const supplierNames = Object.fromEntries(sup.map((s) => [s.agentId, s.name]));
  const roaster = sup.find((s) => s.slug === 'harbour-roast');
  const lookalike = sup.find((s) => !s.onMandate);

  // the worked example in step 3: the standing beans order, eight in ten bags arriving
  const beansCart = night.find((c) => c.supplier === 'harbour-roast' && c.lines[0].sku === 'beans-house-blend-1kg');
  const beansQty = SCRIPTED_PLAN.lines.find((l) => l.sku === 'beans-house-blend-1kg')?.qty ?? 10;
  const arrived = Math.floor((beansQty * 8) / 10);
  const unit = BigInt(beansCart?.lines[0].unitPrice ?? 0);
  const beans = itemWords('beans-house-blend-1kg');

  const c = (name: string, address: string) => (
    <a className="link ext" href={contractUrl(address)} target="_blank" rel="noreferrer">
      {name}
    </a>
  );

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="grain" aria-hidden="true" />
      <SiteNav current="home" />
      <main id="main">
        <section className="wrap hero" aria-labelledby="hero-title">
          <div
            className="pool"
            aria-hidden="true"
            style={{ left: '44%', top: -120, width: 640, height: 420, background: 'radial-gradient(closest-side, rgba(91,61,245,.07), transparent)' }}
          />
          <h1 className="h1 reveal d1" id="hero-title">
            Pay for what arrived.
            <br />
            Nothing else.
          </h1>
          <div className="intro">
            <div className="lead reveal d2">
              <p className="sub">
                Each order your purchasing agent places is held, not paid. Count the delivery in: the supplier gets what
                arrived, and the rest comes back to you.
              </p>
              <p className="proofline">
                <i aria-hidden="true" />
                {w.mode === 'live'
                  ? 'Live on QDay Aevum testnet. Every hold, capture and release is a transaction you can open.'
                  : 'Running against a local fork of QDay Aevum testnet.'}
              </p>
            </div>
            <div className="act reveal d3">
              <Link className="btn primary" href="/app">
                Run a night of orders
              </Link>
              <Link className="btn ghost" href="/proof">
                See the proof
              </Link>
            </div>
          </div>
          <HeroMandate mandate={m} night={night} cafe={w.fixture.cafe.name} />
        </section>

        <section className="wrap section rule" id="why" aria-labelledby="why-title">
          <p className="lede" id="why-title">
            Spend caps decide how much an agent can lose. <span className="soft">Checkweigh decides it loses nothing it didn’t agree to.</span>
          </p>
          <ol className="steps">
            <li className="step">
              <span className="n">01</span>
              <h3>Sign the mandate</h3>
              <p>
                Once. {numberWord(m.payees.length, true)} suppliers, what each may sell, how many and at what price. {tusd(m.maxPerOrder)} an order,{' '}
                {tusd(m.budget)} and {m.maxOrders} orders {periodWords(m.period)}, for {m.days} days. Signed with ECDSA and{' '}
                <span className="nb">ML-DSA-65</span>, and both are checked on-chain.
              </p>
            </li>
            <li className="step">
              <span className="n">02</span>
              <h3>Hold every order</h3>
              <p>
                The supplier signs the cart and the money is held on Aevum, not paid. A lookalike supplier, a substitution, a
                crept price or a replayed cart is refused by the contracts, and nothing is held.
              </p>
            </li>
            <li className="step">
              <span className="n">03</span>
              <h3>Pay what arrived</h3>
              <p>
                Count the delivery in. {arrived} of {beansQty} {beans.unitMany} arrived: {tusd(unit * BigInt(arrived))} goes to{' '}
                {roaster?.name ?? 'the roaster'} and {tusd(unit * BigInt(beansQty - arrived))} comes back to the café. A bill for all{' '}
                {beansQty} is refused.
              </p>
            </li>
          </ol>
        </section>

        {pack ? <TrapCompare pack={pack} items={items} suppliers={supplierNames} /> : null}

        <section className="wrap section rule" id="how" aria-labelledby="how-title">
          <h2 className="h2" id="how-title">
            An AP2 mandate the chain enforces, and an x402 hold that pays out only on count-in.
          </h2>
          <ol className="flow">
            <li className="stagecol">
              <span className="node" aria-hidden="true" />
              <h3>The owner’s mandate</h3>
              <p>
                AP2 open checkout and payment mandates, registered from the café’s account. The agent’s session key is bound
                to that mandate and can sign nothing else.
              </p>
              <div className="contracts">
                {c('MandateRegistry', d.mandateRegistry)}
                {c('MandatePolicy', d.mandatePolicy)}
              </div>
            </li>
            <li className="stagecol">
              <span className="node" aria-hidden="true" />
              <h3>A hold, not a payment</h3>
              <p>
                Every order is x402 auth-capture with a policy operator. The supplier signs the cart, the agent signs a closed
                mandate, and the registry checks both in the same transaction that places the hold.
              </p>
              <div className="contracts">
                {c('CheckweighOperator', d.checkweighOperator)}
                {c('AuthCaptureEscrow', d.authCaptureEscrow)}
              </div>
            </li>
            <li className="stagecol">
              <span className="node" aria-hidden="true" />
              <h3>Count-in</h3>
              <p>
                When the delivery arrives, the agent signs a goods receipt. Its value is the most the supplier can capture.
                If nothing arrives, a dispute keeps the hold from the supplier.
              </p>
              <div className="contracts">
                {c('GoodsReceipt', d.goodsReceipt)}
                {c('CheckweighPolicy', d.checkweighPolicy)}
              </div>
            </li>
            <li className="stagecol">
              <span className="node" aria-hidden="true" />
              <h3>Settle</h3>
              <p>
                Anyone can settle. The supplier is paid for what was counted in, the rest goes back to the café, and the
                supplier’s fill rate is written to its ERC-8004 reputation.
              </p>
              <div className="contracts">{c('ReputationRegistry', d.reputationRegistry)}</div>
            </li>
          </ol>
          <div className="pair">
            <div className="cell note">
              <h3>Suppliers are identities, not names</h3>
              <p>
                {roaster ? `${roaster.name} is #${roaster.agentId}` : 'Each supplier is an identity'} on QDay’s ERC-8004
                AgentIdentity registry. The mandate lists identities, so{' '}
                {lookalike ? `“${lookalike.name}” (#${lookalike.agentId})` : 'a lookalike'} is a stranger however close the name.
                Every settled order adds a fill-rate entry to the supplier’s reputation.
              </p>
              <div className="contracts">{c('AgentIdentity', d.agentIdentity)}</div>
            </div>
            <div className="cell note">
              <h3>The owner signs twice</h3>
              <p>
                The café’s account is a Kernel smart account whose owner operations need an ECDSA signature and an{' '}
                <span className="nb">ML-DSA-65</span> (FIPS 204) signature, both verified on-chain. Breaking the ECDSA key alone cannot change the mandate.
              </p>
              <div className="contracts">
                {c('HybridValidator', d.hybridValidator)}
                {c('MLDSA65Verifier', d.mldsa65Verifier)}
                <a className="link ext" href={addressUrl(w.fixture.cafe.account)} target="_blank" rel="noreferrer">
                  The café’s account
                </a>
              </div>
            </div>
          </div>
        </section>

        <section className="wrap section rule" id="developers" aria-labelledby="dev-title">
          <div className="devs">
            <div>
              <h2 className="h2" id="dev-title">
                Build on the same pieces.
              </h2>
              <p className="body" style={{ marginTop: 24 }}>
                This site runs on the open-source packages in the repository. Its API is the same facilitator, bundler and
                supplier storefronts, so an agent of your own can buy through it.
              </p>
              <p style={{ marginTop: 32 }}>
                <a className="btn ghost" href={REPO_URL} target="_blank" rel="noreferrer">
                  Read the source
                </a>
              </p>
            </div>
            <div>
              <ul className="devlist">
                <li>
                  <h3>SDK</h3>
                  <p>
                    Typed AP2 mandates, x402 auth-capture payloads, Kernel and <span className="nb">ML-DSA-65</span> helpers.
                  </p>
                  <a href={repoPath('packages/sdk')} target="_blank" rel="noreferrer">
                    <code>packages/sdk</code>
                  </a>
                </li>
                <li>
                  <h3>Facilitator</h3>
                  <p>x402 verify and settle for policy-operator holds, plus count-in and close-out.</p>
                  <code>/api/facilitator</code>
                </li>
                <li>
                  <h3>Bundler</h3>
                  <p>ERC-4337 v0.7 JSON-RPC for the owner’s hybrid-signed user operations.</p>
                  <code>/api/bundler</code>
                </li>
                <li>
                  <h3>MCP server</h3>
                  <p>Any MCP client can buy, count in and settle within the café’s mandate.</p>
                  <a href={repoPath('packages/mcp')} target="_blank" rel="noreferrer">
                    <code>packages/mcp</code>
                  </a>
                </li>
              </ul>
              <pre className="codeblock" aria-label="Example calls">
                <span className="c"># what this facilitator supports{'\n'}</span>
                {'GET  /api/facilitator/supported\n\n'}
                <span className="c"># a supplier’s cart behind a 402{'\n'}</span>
                {'POST /api/merchants/harbour-roast/checkout\n\n'}
                <span className="c"># check every claim on this site against the chain, no keys{'\n'}</span>
                {'pnpm verify:onchain'}
              </pre>
            </div>
          </div>
        </section>
      </main>
      <Footer mode={w.mode} />
    </>
  );
}
