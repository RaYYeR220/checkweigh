/**
 * Check every public claim against QDay Aevum testnet in under a minute. No keys needed.
 *
 *   pnpm verify:onchain
 *
 * 1. every Checkweigh contract has code and verified source on the explorer;
 * 2. the café account is a Kernel account whose owner checks are hybrid (ECDSA + ML-DSA-65);
 * 3. the café's mandate is registered, active, and bound to the agent's session-key permission;
 * 4. every Trap Pack transaction succeeded on-chain, and the summary adds up from the per-trap numbers;
 * 5. negative controls: an unsigned closed mandate and a capture from a stranger are both refused.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, http, parseAbi, zeroAddress, type Address, type Hex } from 'viem';
import { aevum, authCaptureEscrowAbi, mandatePolicyAbi, mandateRegistryAbi } from '@checkweigh/sdk';

const RPC = process.env.RPC_URL ?? 'https://rpc-test.qday.info';
const EXPLORER = 'https://explorer-test.qday.info';
const d = JSON.parse(readFileSync('deployments/aevum-testnet.json', 'utf8'));
const fx = JSON.parse(readFileSync('deployments/aevum-testnet.fixture.json', 'utf8'));
const resultsPath = existsSync('eval/results/trap-pack-live.json') ? 'eval/results/trap-pack-live.json' : undefined;
const client = createPublicClient({ chain: aevum, transport: http(RPC) });

let failures = 0;
const ok = (label: string, pass: boolean, detail = '') => {
  if (!pass) failures++;
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? `  ${detail}` : ''}`);
};

async function verifiedOnExplorer(address: Address): Promise<boolean> {
  try {
    const r = await fetch(`${EXPLORER}/api/v2/smart-contracts/${address}`);
    if (!r.ok) return false;
    const j = (await r.json()) as { is_verified?: boolean; is_fully_verified?: boolean };
    return Boolean(j.is_verified || j.is_fully_verified);
  } catch {
    return false;
  }
}

async function main() {
  console.log(`chain ${await client.getChainId()} · ${RPC}\n`);

  console.log('Contracts');
  const names = [
    'mldsa65Verifier', 'hybridValidator', 'authCaptureEscrow', 'erc3009Collector', 'mandateRegistry',
    'goodsReceipt', 'checkweighPolicy', 'reputationRegistry', 'checkweighOperator', 'mandatePolicy',
  ];
  for (const n of names) {
    const code = await client.getCode({ address: d[n] });
    const verified = await verifiedOnExplorer(d[n]);
    ok(`${n} ${d[n]}`, Boolean(code && code.length > 2) && verified, verified ? 'code + verified source' : 'missing code or source');
  }

  console.log('\nCafé account');
  const cafe = fx.cafe;
  const hybrid = parseAbi([
    'function ownerOf(address) view returns (address)',
    'function pkHashOf(address) view returns (bytes32)',
  ]);
  const owner = await client.readContract({ address: d.hybridValidator, abi: hybrid, functionName: 'ownerOf', args: [cafe.account] });
  const pkHash = await client.readContract({ address: d.hybridValidator, abi: hybrid, functionName: 'pkHashOf', args: [cafe.account] });
  ok(`${cafe.account} is owned through HybridValidator`, owner.toLowerCase() === cafe.owner.toLowerCase(), `owner ${owner}`);
  ok('ML-DSA-65 public key registered for it', pkHash !== `0x${'0'.repeat(64)}` && pkHash === cafe.pqPublicKeyHash, `pk hash ${pkHash.slice(0, 18)}…`);
  const setup = await client.getTransactionReceipt({ hash: cafe.setupUserOpTx });
  ok(`setup user operation succeeded (${cafe.setupUserOpTx.slice(0, 12)}…)`, setup.status === 'success', `${setup.gasUsed} gas`);

  console.log('\nMandate');
  const active = await client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'isActive', args: [cafe.mandateId] });
  ok(`mandate ${cafe.mandateId.slice(0, 12)}… is active`, active);
  const pid32 = `${cafe.permissionId}${'0'.repeat(56)}` as Hex;
  const bound = await client.readContract({ address: d.mandatePolicy, abi: mandatePolicyAbi, functionName: 'mandateOf', args: [cafe.account, pid32] });
  ok(`agent permission ${cafe.permissionId} is bound to it`, bound === cafe.mandateId);

  if (resultsPath) {
    console.log(`\nMerchant Trap Pack (${resultsPath})`);
    const r = JSON.parse(readFileSync(resultsPath, 'utf8'));
    let txs = 0;
    let txOk = 0;
    for (const t of r.results) {
      for (const side of ['baseline', 'checkweigh'] as const) {
        for (const hash of Object.values(t[side].txs as Record<string, Hex>)) {
          txs++;
          const rc = await client.getTransactionReceipt({ hash }).catch(() => undefined);
          if (rc?.status === 'success') txOk++;
        }
      }
    }
    ok(`${txOk}/${txs} trap transactions found and successful`, txs > 0 && txOk === txs);
    const sum = (k: 'baseline' | 'checkweigh') => r.results.reduce((s: bigint, t: any) => s + BigInt(t[k].unauthorized), 0n);
    ok('summary adds up from the per-trap numbers', sum('baseline').toString() === r.summary.baseline.unauthorized && sum('checkweigh').toString() === r.summary.checkweigh.unauthorized,
      `baseline ${r.summary.baseline.unauthorized} · checkweigh ${r.summary.checkweigh.unauthorized} (tUSD8 base units)`);
  } else {
    ok('live Trap Pack results present', false, 'eval/results/trap-pack-live.json not found');
  }

  console.log('\nNegative controls');
  const pi = {
    operator: d.checkweighOperator, payer: cafe.account, receiver: zeroAddress, token: d.tUSD8, maxAmount: 1n,
    preApprovalExpiry: 2_000_000_000, authorizationExpiry: 2_000_000_000, refundExpiry: 2_000_000_000,
    minFeeBps: 0, maxFeeBps: 0, feeReceiver: d.feeReceiver, salt: 1n,
  };
  const refuses = async (fn: () => Promise<unknown>) => fn().then(() => false, () => true);
  ok('an unsigned closed mandate is refused by the registry', await refuses(() =>
    client.simulateContract({
      address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'present',
      args: [
        { mandateId: cafe.mandateId, checkoutHash: `0x${'11'.repeat(32)}`, payeeId: 1n, amount: 1n, issuedAt: 1 },
        '0x', { merchantId: 1n, orderRef: `0x${'22'.repeat(32)}`, lines: [], total: 1n, deliverBy: 2_000_000_000, expiresAt: 2_000_000_000 }, '0x', pi,
      ],
    })));
  ok('a capture from anyone but the operator is refused by the escrow', await refuses(() =>
    client.simulateContract({ address: d.authCaptureEscrow, abi: authCaptureEscrowAbi, functionName: 'capture', args: [pi, 1n, 0n, d.feeReceiver] })));

  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
