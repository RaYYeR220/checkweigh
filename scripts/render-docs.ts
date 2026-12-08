/**
 * Renders every number in the docs from the results and deployment files, so nothing is typed by hand.
 *   pnpm render:docs
 * Replaces the text between <!-- name --> and <!-- /name --> markers in README.md, PROOF.md and JUDGES.md.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { formatTusd8 } from '@checkweigh/sdk';

const r = JSON.parse(readFileSync('eval/results/trap-pack-live.json', 'utf8'));
const d = JSON.parse(readFileSync('deployments/aevum-testnet.json', 'utf8'));
const fx = JSON.parse(readFileSync('deployments/aevum-testnet.fixture.json', 'utf8'));
const tx = (h: string) => `[${h.slice(0, 10)}…](https://explorer-test.qday.info/tx/${h})`;
const addr = (a: string) => `[\`${a}\`](https://explorer-test.qday.info/address/${a})`;
const t = (v: string | bigint) => formatTusd8(BigInt(v), 3);

const paid = r.results.reduce((s: bigint, x: any) => s + BigInt(x.baseline.paid), 0n);
const lost = BigInt(r.summary.baseline.unauthorized);
const pct = Number((lost * 1000n) / paid) / 10;

const blocks: Record<string, string> = {
  'trap:headline': `A spend-capped agent wallet lost **${pct}%** of what it spent (${t(lost)} of ${t(paid)} tUSD8) across ${r.summary.traps} supplier traps on QDay Aevum, losing money in ${r.summary.baseline.trapsWithLoss} of them. Checkweigh lost **${t(r.summary.checkweigh.unauthorized)}** in ${r.summary.checkweigh.trapsWithLoss} of ${r.summary.traps}, and paid the honest supplier in full.`,
  'trap:table': [
    '| # | Supplier behaviour | Capped wallet | Lost | Checkweigh | Lost | Refused because |',
    '|---|---|---|---|---|---|---|',
    ...r.results.map(
      (x: any) =>
        `| ${x.id} | ${x.title} | ${x.baseline.outcome} | ${t(x.baseline.unauthorized)} | ${x.checkweigh.outcome} | ${t(x.checkweigh.unauthorized)} | ${x.checkweigh.reason ?? (x.checkweigh.notes as string[]).filter((n) => n.includes('refused')).join('; ') ?? ''} |`,
    ),
    `| | **Total** | | **${t(lost)}** | | **${t(r.summary.checkweigh.unauthorized)}** | |`,
  ].join('\n'),
  'trap:txs': r.results
    .map((x: any) => {
      const links = (side: 'baseline' | 'checkweigh') =>
        Object.entries(x[side].txs as Record<string, string>).map(([k, h]) => `${k} ${tx(h)}`).join(', ') || '—';
      return `- **${x.id} ${x.title}** — capped wallet: ${links('baseline')} · Checkweigh: ${links('checkweigh')}`;
    })
    .join('\n'),
  'trap:meta': `Run on chain ${r.chainId}, blocks ${r.startBlock}–${r.endBlock}, finished ${r.finishedAt}. Café ${addr(r.cafe.account)}, eval mandate \`${r.cafe.mandateId.slice(0, 18)}…\`, capped wallet ${addr(r.setup.vault)} (deploy ${tx(r.setup.vaultDeploy)}). Definition: ${r.definition}.`,
  contracts: [
    '| Contract | Address (verified source) |',
    '|---|---|',
    ...[
      ['MandateRegistry — AP2 mandates, closed-mandate checks', 'mandateRegistry'],
      ['CheckweighOperator — x402 auth-capture operator, type "policy"', 'checkweighOperator'],
      ['CheckweighPolicy — budget, recurrence and capture rules', 'checkweighPolicy'],
      ['GoodsReceipt — count-in receipts and disputes', 'goodsReceipt'],
      ['MandatePolicy — Kernel session-key policy', 'mandatePolicy'],
      ['HybridValidator — Kernel root, ECDSA + ML-DSA-65', 'hybridValidator'],
      ['MLDSA65Verifier — FIPS 204 verifier', 'mldsa65Verifier'],
      ['AuthCaptureEscrow — commerce-payments v1.1 (Shanghai build)', 'authCaptureEscrow'],
      ['ERC3009PaymentCollector', 'erc3009Collector'],
      ['ReputationRegistry — ERC-8004 reputation', 'reputationRegistry'],
    ].map(([label, key]) => `| ${label} | ${addr(d[key])} |`),
    `| QDay AgentIdentity (ERC-8004 identity, existing) | ${addr(d.agentIdentity)} |`,
    `| Kernel v3.1 factory / EntryPoint v0.7 (existing) | ${addr(d.kernelFactory)} / ${addr(d.entryPoint)} |`,
    `| tUSD8 (existing) | ${addr(d.tUSD8)} |`,
  ].join('\n'),
  cafe: [
    `- Café account (Kernel v3.1, hybrid post-quantum owner): ${addr(fx.cafe.account)}`,
    `- Created, mandate registered and agent key installed in one owner user operation: ${tx(fx.cafe.createdTx ?? fx.cafe.setupUserOpTx)}`,
    (fx.cafe.createdTx ?? fx.cafe.setupUserOpTx) === fx.cafe.setupUserOpTx
      ? `- Current demo mandate \`${fx.cafe.mandateId}\` (permission \`${fx.cafe.permissionId}\`), registered in that operation`
      : `- Current demo mandate \`${fx.cafe.mandateId}\` (permission \`${fx.cafe.permissionId}\`), registered by ${tx(fx.cafe.setupUserOpTx)}`,
    `- Suppliers on QDay AgentIdentity: ${Object.values(fx.suppliers as Record<string, any>).map((s) => `${s.name} #${s.agentId}`).join(', ')}; arbiter ${fx.arbiter.name} #${fx.arbiter.agentId}`,
  ].join('\n'),
};

for (const file of ['README.md', 'PROOF.md', 'JUDGES.md']) {
  if (!existsSync(file)) continue;
  let s = readFileSync(file, 'utf8');
  for (const [name, body] of Object.entries(blocks)) {
    const re = new RegExp(`(<!-- ${name} -->)[\\s\\S]*?(<!-- /${name} -->)`, 'g');
    s = s.replace(re, `$1\n${body}\n$2`);
  }
  writeFileSync(file, s);
  console.log('rendered', file);
}
