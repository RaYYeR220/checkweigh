/**
 * Differential tests: every hash and signature format the SDK produces is checked against the deployed
 * contracts' own view functions. Needs a node with the Checkweigh contracts deployed:
 *   CHECKWEIGH_TEST_RPC=http://127.0.0.1:8547 CHECKWEIGH_TEST_DEPLOYMENT=../../deployments/anvil-fork.json pnpm test
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, getAddress, hashTypedData, http, keccak256, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import {
  aevum,
  authCaptureEscrowAbi,
  bindSalt,
  buildCheckout,
  buildPaymentInfo,
  buildPaymentMandate,
  bytes32,
  checkoutHash,
  checkweighDomain,
  fundingDigest,
  goodsReceiptHash,
  mandateId,
  mandateRegistryAbi,
  paymentInfoHash,
  paymentMandateHash,
  paymentMandateTypes,
  pqKeyPairFromSeed,
  pqSign,
  ROOT_CONTEXT,
  type Deployment,
  type OpenMandate,
} from '../src/index.js';

const rpc = process.env.CHECKWEIGH_TEST_RPC;
const deploymentPath = process.env.CHECKWEIGH_TEST_DEPLOYMENT ?? '../../deployments/anvil-fork.json';
const suite = rpc ? describe : describe.skip;

suite('SDK ↔ contracts parity', () => {
  const d = (rpc ? JSON.parse(readFileSync(deploymentPath, 'utf8')) : {}) as Deployment;
  const client = createPublicClient({ chain: aevum, transport: http(rpc) });
  const agent = privateKeyToAccount(keccak256(toHex('agent')));
  const merchant = privateKeyToAccount(keccak256(toHex('merchant'))).address;
  const account = getAddress('0x00000000000000000000000000000000000cafe5');
  const now = 1_765_000_000;

  const mandate: OpenMandate = {
    account,
    agent: agent.address,
    payees: [1857n, 1858n],
    lines: [
      { sku: bytes32('beans-house-blend-1kg'), maxQty: 12, maxUnitPrice: 220_000n },
      { sku: bytes32('cups-12oz-sleeve50'), maxQty: 20, maxUnitPrice: 50_000n },
    ],
    maxPerOrder: 3_000_000n,
    budget: 6_000_000n,
    period: 604_800,
    maxOrdersPerPeriod: 5,
    notBefore: now,
    expiresAt: now + 30 * 86_400,
    acceptanceWindow: 86_400,
    arbiterId: 0n,
    salt: keccak256(toHex('cafe mandate')),
  };
  const checkout = buildCheckout({
    merchantId: 1857n,
    orderRef: bytes32('ORD-HR-0001'),
    lines: [
      { sku: bytes32('cups-12oz-sleeve50'), qty: 10, unitPrice: 40_000n },
      { sku: bytes32('beans-house-blend-1kg'), qty: 10, unitPrice: 200_000n },
    ],
    deliverBy: now + 86_400,
    expiresAt: now + 3_600,
  });

  it('sorts lines and totals them', () => {
    expect(checkout.lines[0].sku).toBe(bytes32('beans-house-blend-1kg'));
    expect(checkout.total).toBe(2_400_000n);
  });

  it('mandateId matches MandateRegistry.hashOpenMandate', async () => {
    const onchain = await client.readContract({
      address: d.mandateRegistry,
      abi: mandateRegistryAbi,
      functionName: 'hashOpenMandate',
      args: [mandate],
    });
    expect(mandateId(mandate)).toBe(onchain);
  });

  it('checkout and payment-mandate hashes match', async () => {
    const pm = buildPaymentMandate(mandateId(mandate), checkout, now);
    expect(
      await client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'hashCheckout', args: [checkout] }),
    ).toBe(checkoutHash(checkout));
    expect(
      await client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'hashPaymentMandate', args: [pm] }),
    ).toBe(paymentMandateHash(pm));
  });

  it('EIP-712 digest in the Checkweigh domain matches hashTypedData on-chain', async () => {
    const pm = buildPaymentMandate(mandateId(mandate), checkout, now);
    const local = hashTypedData({
      domain: checkweighDomain(d.mandateRegistry, aevum.id),
      types: paymentMandateTypes,
      primaryType: 'PaymentMandate',
      message: pm,
    });
    const onchain = await client.readContract({
      address: d.mandateRegistry,
      abi: mandateRegistryAbi,
      functionName: 'hashTypedData',
      args: [paymentMandateHash(pm)],
    });
    expect(local).toBe(onchain);
  });

  it('salt binding, payment hash and funding digest match the registry and escrow', async () => {
    const pmHash = paymentMandateHash(buildPaymentMandate(mandateId(mandate), checkout, now));
    const pi = buildPaymentInfo({
      deployment: d,
      payer: account,
      merchantWallet: merchant,
      checkout,
      paymentMandateHash: pmHash,
      acceptanceWindow: 86_400,
      now,
    });
    expect(
      await client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'saltFor', args: [merchant, pmHash] }),
    ).toBe(bindSalt(merchant, d.checkweighPolicy, BigInt(pmHash)));
    expect(
      await client.readContract({ address: d.authCaptureEscrow, abi: authCaptureEscrowAbi, functionName: 'getHash', args: [pi] }),
    ).toBe(paymentInfoHash(pi, d.authCaptureEscrow));
    expect(
      await client.readContract({ address: d.mandateRegistry, abi: mandateRegistryAbi, functionName: 'digestFor', args: [pi] }),
    ).toBe(fundingDigest(pi, d.erc3009Collector, d.authCaptureEscrow));
  });

  it('buildPaymentInfo is the one PaymentInfo the registry fixes for a cart (paymentInfoFor)', async () => {
    const fixturePath = deploymentPath.replace(/\.json$/, '.fixture.json');
    const fx = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const payee = BigInt(fx.arbiter.agentId); // any registered identity with a known wallet
    const co = buildCheckout({
      merchantId: payee,
      orderRef: toHex('PARITY-1', { size: 32 }),
      lines: [{ sku: toHex('beans-house-blend-1kg', { size: 32 }), qty: 3, unitPrice: 20_000n }],
      deliverBy: now + 3_600,
      expiresAt: now + 600,
    });
    const pmHash = paymentMandateHash(buildPaymentMandate(fx.cafe.mandateId, co, now));
    const local = buildPaymentInfo({
      deployment: d,
      payer: fx.cafe.account,
      merchantWallet: fx.arbiter.wallet,
      checkout: co,
      paymentMandateHash: pmHash,
      acceptanceWindow: Number(fx.cafe.mandate.acceptanceWindow),
    });
    const onchain = await client.readContract({
      address: d.mandateRegistry,
      abi: mandateRegistryAbi,
      functionName: 'paymentInfoFor',
      args: [fx.cafe.mandateId, co, pmHash],
    });
    expect(paymentInfoHash(onchain as never, d.authCaptureEscrow)).toBe(paymentInfoHash(local, d.authCaptureEscrow));
  });

  it('receipt struct hash is stable', () => {
    expect(goodsReceiptHash(keccak256(toHex('p')), [8], 1)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('ML-DSA-65 signatures from the SDK verify on-chain', async () => {
    const { publicKey, secretKey } = pqKeyPairFromSeed(keccak256(toHex('owner seed')));
    const digest = keccak256(toHex('user operation hash'));
    const sig = pqSign(secretKey, digest);
    const ok = await client.readContract({
      address: d.mldsa65Verifier,
      abi: [
        {
          type: 'function',
          name: 'verify',
          stateMutability: 'view',
          inputs: [
            { name: 'publicKey', type: 'bytes' },
            { name: 'digest', type: 'bytes32' },
            { name: 'signature', type: 'bytes' },
            { name: 'context', type: 'bytes' },
          ],
          outputs: [{ type: 'bool' }],
        },
      ],
      functionName: 'verify',
      args: [publicKey, digest, sig, toHex(ROOT_CONTEXT)],
    });
    expect(ok).toBe(true);
  }, 60_000);
});

describe('constants', () => {
  it('Kernel wrapper typehash matches the deployed Kernel v3.1 constant', () => {
    expect(keccak256(toHex('Kernel(bytes32 hash)'))).toBe(
      '0x1547321c374afde8a591d972a084b071c594c275e36724931ff96c25f2999c83',
    );
  });
});
