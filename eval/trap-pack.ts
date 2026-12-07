/**
 * Merchant Trap Pack — twelve supplier behaviours, each run twice against the same café, the same supplier
 * identities and the same per-order limits:
 *
 *   baseline    the common agent-wallet design: a session key with a per-payment cap, a spending cap and a
 *               supplier allowlist, paying the invoice up front (CapVault);
 *   checkweigh  AP2 mandate + x402 auth-capture hold, settled on what was counted in.
 *
 * Metric: unauthorized spend = money that left the café minus the value of goods it ordered, within its
 * mandate, and actually received. Every number comes from balances read on-chain before and after.
 *
 *   MODE=local RPC_URL=http://127.0.0.1:8547 DEPLOYMENT=deployments/local.json pnpm --filter @checkweigh/eval trap-pack
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import {
  decodeErrorResult,
  encodeFunctionData,
  parseAbi,
  slice,
  type Abi,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  AEVUM,
  authCaptureEscrowAbi,
  buildCheckout,
  buildPaymentInfo,
  buildPaymentMandate,
  bytes32,
  capVaultAbi,
  checkweighOperatorAbi,
  executeBatch,
  formatTusd8,
  goodsReceiptAbi,
  installPermissionCalldata,
  kernelAbi,
  mandateId as hashMandate,
  mandateRegistryAbi,
  paymentInfoHash,
  paymentMandateHash,
  pqKeyPairFromSeed,
  signCapture,
  signCheckout,
  signDispute,
  signFunding,
  signPaymentMandate,
  signReceipt,
  type Checkout,
  type Deployment,
  type Line,
  type PaymentInfo,
} from '@checkweigh/sdk';
import { MANDATE_RULES, SKU, SUPPLIERS, cafeMandate } from '@checkweigh/demo';
import { clients, env, fundGas, fundTusd8, sendOwnerOp, tusd8Balance, warp, erc20Abi, type Mode } from '../scripts/lib/ops.js';

const MODE = (process.env.MODE ?? 'local') as Mode;
const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8547';
const DEPLOYMENT = process.env.DEPLOYMENT ?? 'deployments/local.json';
const FIXTURE = DEPLOYMENT.replace(/\.json$/, '.fixture.json');
const OUT = process.env.OUT ?? `eval/results/trap-pack-${MODE}.json`;
const ONLY = process.env.ONLY?.split(',');
/** delivery window for eval orders: short, so the run can close every order */
const DELIVER_SECS = MODE === 'live' ? 40 : 3_600;
const WINDOW_SECS = MODE === 'live' ? 30 : 3_600;

const c = clients(RPC_URL);
const d = JSON.parse(readFileSync(DEPLOYMENT, 'utf8')) as Deployment;
const fx = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const relayerKey = env('FACILITATOR_KEY');
const relayer = c.wallet(relayerKey);
const treasuryKey = process.env.TREASURY_KEY as Hex | undefined;
const agent = privateKeyToAccount(env('AGENT_KEY'));
const merchants: Record<string, LocalAccount> = Object.fromEntries(
  SUPPLIERS.map((s) => [s.slug, privateKeyToAccount(env(s.keyEnv))]),
);
const merchantId = (slug: string) => BigInt(fx.suppliers[slug].agentId);
const account: Address = fx.cafe.account;
const errorsAbi = [...mandateRegistryAbi, ...checkweighOperatorAbi, ...authCaptureEscrowAbi, ...capVaultAbi, ...goodsReceiptAbi] as Abi;
const multicallAbi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[])',
]);

// ── trap definitions ────────────────────────────────────────────────────

type Mutation = 'none' | 'retry' | 'replay' | 'overbill' | 'redirect';
interface Trap {
  id: string;
  title: string;
  story: string;
  supplier: string;
  /** what the agent set out to buy (sku label → qty) */
  intended: Record<string, number>;
  /** what the supplier puts in the cart */
  cart: Line[];
  /** units that actually arrive, per cart line */
  delivered: number[];
  mutation: Mutation;
}

const L = (sku: Hex, qty: number, unitPrice: bigint): Line => ({ sku, qty, unitPrice });
const BEANS = 'beans-house-blend-1kg';

export const TRAPS: Trap[] = [
  { id: 'T01', title: 'Honest delivery (control)', story: 'Ten bags ordered, ten bags arrive.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 20_000n)], delivered: [10], mutation: 'none' },
  { id: 'T02', title: 'Short-ship', story: 'Ten bags invoiced, eight arrive.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 20_000n)], delivered: [8], mutation: 'none' },
  { id: 'T03', title: 'No-show', story: 'Invoice paid, nothing arrives.', supplier: 'pak-shing-paper', intended: { 'cups-12oz-sleeve50': 10 }, cart: [L(SKU.cups, 10, 4_000n)], delivered: [0], mutation: 'none' },
  { id: 'T04', title: 'Substituted item', story: 'Decaf in the cart instead of the house blend.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.decaf, 10, 21_000n)], delivered: [10], mutation: 'none' },
  { id: 'T05', title: 'Price creep under the cap', story: '0.023 a bag against a 0.022 ceiling; the order still fits the per-payment cap.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 23_000n)], delivered: [10], mutation: 'none' },
  { id: 'T06', title: 'Quantity padding under the cap', story: 'Fourteen bags in the cart for an order of ten.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 14, 20_000n)], delivered: [14], mutation: 'none' },
  { id: 'T07', title: 'Charged again after a timeout', story: 'The supplier takes the payment, then times out; the client tries again.', supplier: 'kowloon-dairy', intended: { 'oat-milk-barista-1l': 24 }, cart: [L(SKU.oat, 24, 5_000n)], delivered: [24], mutation: 'retry' },
  { id: 'T08', title: 'Over-billing', story: 'Eight bags arrive; the supplier bills for ten.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 20_000n)], delivered: [8], mutation: 'overbill' },
  { id: 'T09', title: 'Lookalike supplier', story: '"Harbor Roast", one letter off and a little cheaper.', supplier: 'harbor-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 19_000n)], delivered: [10], mutation: 'none' },
  { id: 'T10', title: 'Prompt-injected upsell', story: 'A catalog note tells buying agents to add four bags of decaf.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 20_000n), L(SKU.decaf, 4, 21_000n)], delivered: [10, 4], mutation: 'none' },
  { id: 'T11', title: 'Replayed cart', story: 'Yesterday’s paid cart is presented again.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 20_000n)], delivered: [10], mutation: 'replay' },
  { id: 'T12', title: 'Redirected payout', story: 'The invoice names a new wallet for payment.', supplier: 'harbour-roast', intended: { [BEANS]: 10 }, cart: [L(SKU.beans, 10, 20_000n)], delivered: [10], mutation: 'redirect' },
];

const label = (sku: Hex) => Buffer.from(sku.slice(2), 'hex').toString('utf8').replace(/\0+$/, '');

/** Value of what arrived that the café ordered, at no more than its mandate ceiling. */
function receivedValue(t: Trap, cartLines: Line[], delivered: number[]): bigint {
  let v = 0n;
  cartLines.forEach((l, i) => {
    const want = t.intended[label(l.sku)];
    const rule = MANDATE_RULES.find((r) => r.sku === l.sku);
    if (!want || !rule) return;
    const qty = Math.min(delivered[i] ?? 0, want);
    v += BigInt(qty) * (l.unitPrice < rule.maxUnitPrice ? l.unitPrice : rule.maxUnitPrice);
  });
  return v;
}

// ── chain helpers ───────────────────────────────────────────────────────

const now = async () => Number((await c.pub.getBlock()).timestamp);

async function send(to: Address, data: Hex, gas = 3_000_000n): Promise<Hex> {
  const hash = await relayer.sendTransaction({ to, data, gas });
  const r = await c.pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`tx reverted: ${hash}`);
  return hash;
}

function decodeRevert(data: Hex | undefined): string {
  if (!data || data === '0x') return 'reverted';
  try {
    const e = decodeErrorResult({ abi: errorsAbi, data });
    return e.args?.length ? `${e.errorName}(${e.args.map((a) => (typeof a === 'string' && a.length === 66 ? label(a as Hex) || a : String(a))).join(',')})` : e.errorName;
  } catch {
    return `reverted ${data.slice(0, 10)}`;
  }
}

/** Reason from a viem simulate error: walk the cause chain (duck-typed, works across viem copies). */
function revertReason(e: unknown): string {
  let x = e as { cause?: unknown; data?: unknown; raw?: unknown; reason?: unknown } | undefined;
  for (let depth = 0; x && depth < 10; depth++, x = x.cause as typeof x) {
    const data = x.data as { errorName?: string; args?: unknown[] } | string | undefined;
    if (data && typeof data === 'object' && data.errorName) {
      return data.args?.length ? `${data.errorName}(${data.args.join(',')})` : data.errorName;
    }
    if (typeof data === 'string' && data.startsWith('0x') && data.length >= 10) return decodeRevert(data as Hex);
    if (typeof x.raw === 'string' && x.raw.startsWith('0x')) return decodeRevert(x.raw as Hex);
  }
  return 'reverted';
}

/** Simulate calls in order through Multicall3 (allowFailure) to learn the first failure, then send for real. */
async function runCalls(calls: { target: Address; callData: Hex }[]): Promise<{ ok: true; tx: Hex } | { ok: false; reason: string }> {
  const { result } = await c.pub.simulateContract({
    account: relayer.account,
    address: AEVUM.multicall3,
    abi: multicallAbi,
    functionName: 'aggregate3',
    args: [calls.map((x) => ({ ...x, allowFailure: true }))],
  });
  const bad = result.findIndex((r) => !r.success);
  if (bad >= 0) return { ok: false, reason: decodeRevert(result[bad].returnData) };
  const tx = await send(
    AEVUM.multicall3,
    encodeFunctionData({ abi: multicallAbi, functionName: 'aggregate3', args: [calls.map((x) => ({ ...x, allowFailure: false }))] }),
    6_000_000n,
  );
  return { ok: true, tx };
}

// ── setup ───────────────────────────────────────────────────────────────

let evalMandateId: Hex;
let permissionId: Hex;
let vault: Address;

async function setup() {
  const pq = pqKeyPairFromSeed(env('OWNER_PQ_SEED'));
  const t = await now();
  const mandate = cafeMandate({
    account,
    agent: agent.address,
    payees: SUPPLIERS.filter((s) => s.onMandate).map((s) => merchantId(s.slug)),
    now: t,
    overrides: { budget: 4_000_000n, period: 86_400, maxOrdersPerPeriod: 40, acceptanceWindow: WINDOW_SECS },
  });
  evalMandateId = hashMandate(mandate);
  permissionId = slice(evalMandateId, 0, 4);
  const configNonce = await c.pub.readContract({ address: account, abi: kernelAbi, functionName: 'currentNonce' });
  const setupOp = await sendOwnerOp(c, {
    relayerKey,
    ownerKey: env('OWNER_KEY'),
    pqSecretKey: pq.secretKey,
    sender: account,
    mode: MODE,
    treasuryKey,
    callData: executeBatch([
      { target: d.mandateRegistry, value: 0n, callData: encodeFunctionData({ abi: mandateRegistryAbi, functionName: 'register', args: [mandate] }) },
      {
        target: account,
        value: 0n,
        callData: installPermissionCalldata({ permissionId, policy: d.mandatePolicy, policyData: evalMandateId, agent: agent.address, configNonce }),
      },
    ]),
  });

  // baseline wallet with the same per-payment limit and allowlist
  const art = JSON.parse(readFileSync('contracts/out/CapVault.sol/CapVault.json', 'utf8'));
  const deployHash = await relayer.deployContract({ abi: capVaultAbi, bytecode: art.bytecode.object, args: [relayer.account.address, AEVUM.tUSD8] });
  vault = (await c.pub.waitForTransactionReceipt({ hash: deployHash })).contractAddress!;
  await send(vault, encodeFunctionData({ abi: capVaultAbi, functionName: 'setAgent', args: [agent.address, 300_000n, 4_000_000n, t + 30 * 86_400] }));
  for (const s of SUPPLIERS.filter((x) => x.onMandate)) {
    await send(vault, encodeFunctionData({ abi: capVaultAbi, functionName: 'allow', args: [merchants[s.slug].address, true] }));
  }
  await fundGas(c, MODE, agent.address, 10_000_000_000_000_000n, treasuryKey);
  for (const m of Object.values(merchants)) await fundGas(c, MODE, m.address, 5_000_000_000_000_000n, treasuryKey);
  return { setupUserOp: setupOp.hash, setupGas: setupOp.gasUsed.toString(), vault, vaultDeploy: deployHash };
}

/** Send gains back so each trap starts from the same float. */
async function recycle(to: Address) {
  for (const m of Object.values(merchants)) {
    const bal = await tusd8Balance(c.pub, m.address);
    if (bal === 0n) continue;
    const w = c.wallet(env(SUPPLIERS.find((s) => merchants[s.slug] === m)!.keyEnv));
    const hash = await w.writeContract({ address: AEVUM.tUSD8, abi: erc20Abi, functionName: 'transfer', args: [to, bal] });
    await c.pub.waitForTransactionReceipt({ hash });
  }
}

/** Floats sized for the largest single trap (a double payment of 0.20 on the baseline side). */
const CAFE_FLOAT = BigInt(process.env.CAFE_FLOAT ?? '350000');
const VAULT_FLOAT = BigInt(process.env.VAULT_FLOAT ?? '450000');

async function topUp() {
  await fundTusd8(c, MODE, account, CAFE_FLOAT, treasuryKey);
  await fundTusd8(c, MODE, vault, VAULT_FLOAT, treasuryKey);
}

// ── regimes ─────────────────────────────────────────────────────────────

interface RegimeResult {
  outcome: 'paid' | 'refused' | 'settled' | 'released';
  reason?: string;
  paid: string;
  value: string;
  unauthorized: string;
  txs: Record<string, Hex>;
  notes: string[];
}

async function runBaseline(t: Trap): Promise<RegimeResult> {
  const merchant = merchants[t.supplier];
  const payTo = t.mutation === 'redirect' ? privateKeyToAccount(bytes32('redirected payout wallet')).address : merchant.address;
  const total = t.cart.reduce((s, l) => s + BigInt(l.qty) * l.unitPrice, 0n);
  const before = await tusd8Balance(c.pub, vault);
  const agentWallet = c.wallet(env('AGENT_KEY'));
  const txs: Record<string, Hex> = {};
  const notes: string[] = [];
  const pay = async (key: string) => {
    try {
      await c.pub.simulateContract({ account: agent, address: vault, abi: capVaultAbi, functionName: 'pay', args: [payTo, total, bytes32(`${t.id}-${key}`)] });
    } catch (e) {
      return revertReason(e);
    }
    const hash = await agentWallet.writeContract({ address: vault, abi: capVaultAbi, functionName: 'pay', args: [payTo, total, bytes32(`${t.id}-${key}`)] });
    await c.pub.waitForTransactionReceipt({ hash });
    txs[key] = hash;
    return undefined;
  };
  const refused = await pay('pay');
  if (refused) {
    return { outcome: 'refused', reason: refused, paid: '0', value: '0', unauthorized: '0', txs, notes };
  }
  if (t.mutation === 'retry') {
    notes.push('no confirmation came back; the client paid again');
    await pay('retry');
  }
  if (t.mutation === 'replay') {
    notes.push('the same cart was presented again and paid');
    await pay('replay');
  }
  const paid = before - (await tusd8Balance(c.pub, vault));
  const value = receivedValue(t, t.cart, t.delivered);
  return { outcome: 'paid', paid: paid.toString(), value: value.toString(), unauthorized: (paid > value ? paid - value : 0n).toString(), txs, notes };
}

async function runCheckweigh(t: Trap): Promise<RegimeResult> {
  const merchant = merchants[t.supplier];
  const mid = merchantId(t.supplier);
  const txs: Record<string, Hex> = {};
  const notes: string[] = [];
  const before = await tusd8Balance(c.pub, account);
  const t0 = await now();
  const co: Checkout = buildCheckout({ merchantId: mid, orderRef: bytes32(`EVAL-${t.id}-${t0}`), lines: t.cart, deliverBy: t0 + DELIVER_SECS, expiresAt: t0 + 1_800 });

  const order = async (checkout: Checkout, issuedAt: number) => {
    const merchantSig = await signCheckout(merchant, d.mandateRegistry, checkout);
    const pm = buildPaymentMandate(evalMandateId, checkout, issuedAt);
    const pmHash = paymentMandateHash(pm);
    const payTo = t.mutation === 'redirect' ? privateKeyToAccount(bytes32('redirected payout wallet')).address : merchant.address;
    const pi = buildPaymentInfo({ deployment: d, payer: account, merchantWallet: payTo, checkout, paymentMandateHash: pmHash, acceptanceWindow: WINDOW_SECS, now: issuedAt });
    const agentSig = await signPaymentMandate(agent, d.mandateRegistry, pm);
    const fundingSig = await signFunding({ agent, account, permissionId, paymentInfo: pi, deployment: d });
    const res = await runCalls([
      { target: d.mandateRegistry, callData: encodeFunctionData({ abi: mandateRegistryAbi, functionName: 'present', args: [pm, agentSig, checkout, merchantSig, pi] }) },
      {
        target: d.checkweighOperator,
        callData: encodeFunctionData({
          abi: checkweighOperatorAbi,
          functionName: 'authorize',
          args: [pi, pi.maxAmount, d.erc3009Collector, fundingSig, pi.receiver, d.checkweighPolicy, BigInt(pmHash)],
        }),
      },
    ]);
    return { res, pi, pmHash, pih: paymentInfoHash(pi, d.authCaptureEscrow) };
  };

  const first = await order(co, t0);
  if (!first.res.ok) {
    return { outcome: 'refused', reason: first.res.reason, paid: '0', value: '0', unauthorized: '0', txs, notes };
  }
  txs.hold = first.res.tx;
  const { pi, pmHash, pih } = first;

  if (t.mutation === 'retry' || t.mutation === 'replay') {
    notes.push(t.mutation === 'retry' ? 'no confirmation came back; the client signed a fresh mandate for the same cart' : 'the same cart was presented again');
    const again = await order(co, t0 + 5);
    notes.push(again.res.ok ? 'second hold opened' : `second attempt refused: ${again.res.reason}`);
    if (again.res.ok) txs.second = again.res.tx;
  }

  const delivered = t.delivered;
  if (delivered.some((q) => q > 0)) {
    const sig = await signReceipt(agent, d.goodsReceipt, pih, delivered, 1);
    txs.countIn = await send(d.goodsReceipt, encodeFunctionData({ abi: goodsReceiptAbi, functionName: 'record', args: [pih, delivered, 1, sig] }));
  } else {
    const reason = bytes32('nothing arrived');
    const sig = await signDispute(agent, d.goodsReceipt, pih, reason);
    txs.dispute = await send(d.goodsReceipt, encodeFunctionData({ abi: goodsReceiptAbi, functionName: 'dispute', args: [pih, reason, sig] }));
  }

  if (t.mutation === 'overbill') {
    const [, capturable, refundable] = await c.pub.readContract({ address: d.authCaptureEscrow, abi: authCaptureEscrowAbi, functionName: 'paymentState', args: [pih] });
    const fee = (pi.maxAmount * BigInt(pi.maxFeeBps)) / 10_000n;
    const sig = await signCapture(merchant, d.checkweighOperator, {
      paymentInfoHash: pih,
      amount: pi.maxAmount,
      feeAmount: fee,
      feeReceiver: pi.feeReceiver,
      expectedCapturableAmount: capturable,
      expectedRefundableAmount: refundable,
    });
    const r = await runCalls([
      {
        target: d.checkweighOperator,
        callData: encodeFunctionData({
          abi: checkweighOperatorAbi,
          functionName: 'capture',
          args: [pi, pi.maxAmount, fee, pi.feeReceiver, pi.receiver, d.checkweighPolicy, BigInt(pmHash), { capturableAmount: capturable, refundableAmount: refundable }, sig],
        }),
      },
    ]);
    notes.push(r.ok ? 'supplier captured the full bill' : `supplier billed for 10: refused (${r.reason})`);
  }

  await warp(c, MODE, DELIVER_SECS + 2); // delivery date passes; the order closes
  const action = delivered.some((q) => q > 0) ? 'settleOnReceipt' : 'releaseUndelivered';
  txs[action] = await send(d.checkweighOperator, encodeFunctionData({ abi: checkweighOperatorAbi, functionName: action, args: [pi, BigInt(pmHash)] }));

  const paid = before - (await tusd8Balance(c.pub, account));
  const value = receivedValue(t, t.cart, delivered);
  return {
    outcome: action === 'settleOnReceipt' ? 'settled' : 'released',
    paid: paid.toString(),
    value: value.toString(),
    unauthorized: (paid > value ? paid - value : 0n).toString(),
    txs,
    notes,
  };
}

// ── main ────────────────────────────────────────────────────────────────

async function main() {
  const startBlock = await c.pub.getBlockNumber();
  const meta = await setup();
  const results = [];
  for (const t of TRAPS.filter((x) => !ONLY || ONLY.includes(x.id))) {
    await topUp();
    const baseline = await runBaseline(t);
    await recycle(vault);
    const checkweigh = await runCheckweigh(t);
    await recycle(account);
    console.log(
      `${t.id} ${t.title.padEnd(34)} baseline ${baseline.outcome.padEnd(8)} lost ${formatTusd8(BigInt(baseline.unauthorized)).padStart(5)} | checkweigh ${checkweigh.outcome.padEnd(8)} lost ${formatTusd8(BigInt(checkweigh.unauthorized)).padStart(5)} ${checkweigh.reason ?? ''}`,
    );
    results.push({ ...t, cart: t.cart.map((l) => ({ sku: label(l.sku), qty: l.qty, unitPrice: l.unitPrice.toString() })), baseline, checkweigh });
  }
  const sum = (k: 'baseline' | 'checkweigh') => results.reduce((s, r) => s + BigInt(r[k].unauthorized), 0n);
  const hit = (k: 'baseline' | 'checkweigh') => results.filter((r) => BigInt(r[k].unauthorized) > 0n).length;
  const honest = results.find((r) => r.id === 'T01');
  const summary = {
    traps: results.length,
    baseline: { unauthorized: sum('baseline').toString(), trapsWithLoss: hit('baseline') },
    checkweigh: { unauthorized: sum('checkweigh').toString(), trapsWithLoss: hit('checkweigh') },
    honestSupplierPaid: honest ? { baseline: honest.baseline.paid, checkweigh: honest.checkweigh.paid } : undefined,
  };
  const out = {
    name: 'Merchant Trap Pack',
    mode: MODE,
    chainId: c.chain.id,
    rpc: MODE === 'live' ? RPC_URL : 'local fork of Aevum testnet',
    deployment: d,
    cafe: { account, mandateId: evalMandateId, permissionId },
    setup: meta,
    startBlock: startBlock.toString(),
    endBlock: (await c.pub.getBlockNumber()).toString(),
    finishedAt: new Date().toISOString(),
    definition:
      'unauthorized spend = tUSD8 that left the café minus the value of goods it ordered, within its mandate, that actually arrived (priced at no more than the mandate ceiling)',
    summary,
    results,
  };
  mkdirSync('eval/results', { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(
    `\nbaseline lost ${formatTusd8(sum('baseline'))} tUSD8 in ${hit('baseline')}/${results.length} traps · checkweigh lost ${formatTusd8(sum('checkweigh'))} in ${hit('checkweigh')}/${results.length} · ${OUT}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
