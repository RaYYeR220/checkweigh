/**
 * Shared harness for the integration tests that run against a local Aevum fork with Checkweigh deployed and
 * bootstrapped (suppliers, café account, mandate, agent key):
 *
 *   CHECKWEIGH_TEST_RPC=http://127.0.0.1:8561
 *   CHECKWEIGH_TEST_DEPLOYMENT=../../deployments/local-8561.json   (relative to the package; fixture next to it)
 *   CHECKWEIGH_TEST_ENV=/path/to/keys.env                           (FACILITATOR_KEY, AGENT_KEY, OWNER_KEY,
 *                                                                    OWNER_PQ_SEED, MERCHANT_*_KEY)
 *
 * Without CHECKWEIGH_TEST_RPC the fork suites are skipped. Each test runs inside an evm_snapshot / evm_revert
 * pair, so the fork comes back to the bootstrapped state (time included) after every test.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, http, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { describe } from 'vitest';
import {
  AEVUM,
  aevum,
  bindSalt,
  buildPaymentMandate,
  checkoutFromJson,
  fundingAuthorization,
  paymentMandateHash,
  paymentMandateToJson,
  signFunding,
  signPaymentMandate,
  toBytes32Hex,
  type Deployment,
  type PaymentInfo,
  type PaymentPayload,
  type PaymentRequired,
} from '@checkweigh/sdk';

export const RPC = process.env.CHECKWEIGH_TEST_RPC;
if (RPC && process.env.CHECKWEIGH_TEST_ENV && existsSync(process.env.CHECKWEIGH_TEST_ENV)) {
  process.loadEnvFile(process.env.CHECKWEIGH_TEST_ENV);
}
export const forkSuite = RPC ? describe : describe.skip;

export interface Fixture {
  suppliers: Record<string, { name: string; agentId: string; wallet: Address; onMandate: boolean }>;
  arbiter?: { name: string; agentId: string; wallet: Address };
  cafe: {
    account: Address;
    owner: Address;
    agent: Address;
    permissionId: Hex;
    mandateId: Hex;
    mandate: Record<string, unknown>;
  };
}

const need = (name: string): Hex => {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name} (set CHECKWEIGH_TEST_ENV to the keys file)`);
  return v as Hex;
};

export const MERCHANT_KEY_ENV: Record<string, string> = {
  'harbour-roast': 'MERCHANT_BEANS_KEY',
  'kowloon-dairy': 'MERCHANT_MILK_KEY',
  'pak-shing-paper': 'MERCHANT_CUPS_KEY',
  'harbor-roast': 'MERCHANT_TRAP1_KEY',
};

export function loadWorld() {
  const rpc = RPC!;
  const deploymentPath = process.env.CHECKWEIGH_TEST_DEPLOYMENT ?? '../../deployments/local.json';
  const d = JSON.parse(readFileSync(deploymentPath, 'utf8')) as Deployment;
  const fixture = JSON.parse(readFileSync(deploymentPath.replace(/\.json$/, '.fixture.json'), 'utf8')) as Fixture;
  const client = createPublicClient({
    chain: { ...aevum, rpcUrls: { default: { http: [rpc] } } },
    transport: http(rpc),
  }) as PublicClient;
  const agent = privateKeyToAccount(need('AGENT_KEY'));
  if (agent.address.toLowerCase() !== fixture.cafe.agent.toLowerCase())
    throw new Error('AGENT_KEY is not the café agent');
  return {
    rpc,
    d,
    fixture,
    client,
    agent,
    relayerKey: need('FACILITATOR_KEY'),
    ownerKey: need('OWNER_KEY'),
    ownerPqSeed: need('OWNER_PQ_SEED'),
    merchantKeys: Object.fromEntries(
      Object.entries(MERCHANT_KEY_ENV).map(([slug, env]) => [slug, need(env)]),
    ) as Record<string, Hex>,
  };
}
export type World = ReturnType<typeof loadWorld>;

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
export const tusd8 = (w: World, who: Address) =>
  w.client.readContract({ address: AEVUM.tUSD8, abi: erc20, functionName: 'balanceOf', args: [who] });

export const snapshot = (w: World) => w.client.request({ method: 'evm_snapshot' as never }) as Promise<Hex>;
export const revert = (w: World, id: Hex) => w.client.request({ method: 'evm_revert' as never, params: [id] as never });

export async function warp(w: World, seconds: number) {
  await w.client.request({ method: 'evm_increaseTime' as never, params: [seconds] as never });
  await w.client.request({ method: 'evm_mine' as never });
}

export const chainTime = async (w: World) => Number((await w.client.getBlock({ blockTag: 'latest' })).timestamp);

/**
 * The buying agent's half of x402: close the mandate for the quoted cart and authorize the hold with its
 * session key. `issuedAt` varies the closed mandate (a fresh signature over the same cart).
 */
export async function payFor(w: World, pr: PaymentRequired, opts: { issuedAt?: number } = {}): Promise<PaymentPayload> {
  const req = pr.accepts[0];
  const ap2 = pr.extensions!.ap2!;
  const checkout = checkoutFromJson(ap2.checkout);
  const now = await chainTime(w);
  const pm = buildPaymentMandate(w.fixture.cafe.mandateId, checkout, opts.issuedAt ?? now);
  const pmHash = paymentMandateHash(pm);
  const pi: PaymentInfo = {
    operator: req.extra.captureAuthorizer,
    payer: w.fixture.cafe.account,
    receiver: req.payTo,
    token: req.asset,
    maxAmount: BigInt(req.amount),
    preApprovalExpiry: checkout.expiresAt,
    authorizationExpiry: req.extra.captureDeadline,
    refundExpiry: req.extra.refundDeadline,
    minFeeBps: req.extra.minFeeBps,
    maxFeeBps: req.extra.maxFeeBps,
    feeReceiver: req.extra.feeRecipient,
    salt: bindSalt(req.extra.receiverAuthorizer, req.extra.policy, BigInt(pmHash)),
  };
  const auth = fundingAuthorization(pi, w.d.erc3009Collector, w.d.authCaptureEscrow, w.d.chainId);
  const signature = await signFunding({
    agent: w.agent,
    account: w.fixture.cafe.account,
    permissionId: w.fixture.cafe.permissionId,
    paymentInfo: pi,
    deployment: w.d,
  });
  return {
    x402Version: 2,
    resource: { url: pr.resource.url, method: 'POST' },
    accepted: req,
    payload: {
      authorization: {
        from: auth.from,
        to: auth.to,
        value: auth.value.toString(),
        validAfter: '0',
        validBefore: auth.validBefore.toString(),
        nonce: auth.nonce,
      },
      signature,
      salt: toBytes32Hex(pi.salt),
      saltNonce: pmHash,
    },
    extensions: {
      ap2: {
        vct: 'mandate.payment.1',
        paymentMandate: paymentMandateToJson(pm),
        agentSignature: await signPaymentMandate(w.agent, w.d.mandateRegistry, pm),
        checkout: ap2.checkout,
        merchantSignature: ap2.merchantSignature,
      },
    },
  };
}
