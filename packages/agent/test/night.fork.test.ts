/**
 * A whole night against a local Aevum fork, with the facilitator and the storefronts in-process:
 *   CHECKWEIGH_TEST_RPC=http://127.0.0.1:8561 CHECKWEIGH_TEST_DEPLOYMENT=../../deployments/local-8561.json \
 *   CHECKWEIGH_TEST_ENV=<keys env file> pnpm --filter @checkweigh/agent test
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, http, parseAbi, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it, beforeAll } from 'vitest';
import { AEVUM, aevum, MemoryPaymentStore, type Deployment } from '@checkweigh/sdk';
import { SUPPLIERS } from '@checkweigh/demo';
import { createFacilitator, localFacilitator } from '@checkweigh/facilitator';
import { createMerchants } from '@checkweigh/merchants';
import { cafeFromFixture, runNight, type RunEvent } from '../src/index.js';

const rpc = process.env.CHECKWEIGH_TEST_RPC;
const suite = rpc ? describe : describe.skip;

function loadEnv(path?: string): Record<string, string> {
  if (!path) return {};
  return Object.fromEntries(
    readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

suite('a night at the café', () => {
  let deps: Parameters<typeof runNight>[0];
  let client: PublicClient;
  let cafe: ReturnType<typeof cafeFromFixture>;

  function setup() {
    const env = { ...loadEnv(process.env.CHECKWEIGH_TEST_ENV), ...process.env } as Record<string, string>;
    const deploymentPath = process.env.CHECKWEIGH_TEST_DEPLOYMENT ?? '../../deployments/local-8561.json';
    const d = JSON.parse(readFileSync(deploymentPath, 'utf8')) as Deployment;
    const fixture = JSON.parse(readFileSync(deploymentPath.replace(/\.json$/, '.fixture.json'), 'utf8'));
    client = createPublicClient({ chain: { ...aevum, rpcUrls: { default: { http: [rpc!] } } }, transport: http(rpc) }) as PublicClient;
    cafe = cafeFromFixture(fixture);
    const facilitator = createFacilitator({ rpcUrl: rpc!, deployment: d, relayerKey: env.FACILITATOR_KEY as Hex });
    const merchants = createMerchants({
      rpcUrl: rpc!,
      deployment: d,
      fixture,
      merchantKeys: Object.fromEntries(SUPPLIERS.map((s) => [s.slug, env[s.keyEnv] as Hex])),
      settle: localFacilitator(facilitator).settle,
      deliveryLeadSeconds: 20,
    });
    deps = {
      merchants: async (p: string, i?: RequestInit) => merchants.request(p, i),
      facilitator: async (p: string, i?: RequestInit) => facilitator.request(p, i),
      client,
      deployment: d,
      cafe,
      agent: privateKeyToAccount(env.AGENT_KEY as Hex),
      store: new MemoryPaymentStore(),
    };
  }

  beforeAll(async () => {
    setup();
    // chain time must move on its own for the delivery date to pass
    await client.request({ method: 'evm_setIntervalMining' as never, params: [1] as never });
    const whale = '0x693E322361bdBC101F4028596e89aAcE407Bb09f';
    await client.request({ method: 'anvil_impersonateAccount' as never, params: [whale] as never });
    const erc20 = parseAbi(['function transfer(address,uint256) returns (bool)']);
    const hash = (await client.request({
      method: 'eth_sendTransaction' as never,
      params: [{ from: whale, to: AEVUM.tUSD8, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [cafe.account, 1_000_000n] }) }] as never,
    })) as Hex;
    await client.waitForTransactionReceipt({ hash });
  }, 60_000);

  async function collect(gen: AsyncGenerator<RunEvent>) {
    const events: RunEvent[] = [];
    for await (const e of gen) events.push(e);
    return events;
  }

  it('holds three orders, pays for what arrived, returns the rest, and the agent turns the lookalike away', async () => {
    const events = await collect(
      runNight(deps, {
        stockNote: 'standing order',
        usePlanner: false,
        behaviours: { 'harbour-roast': 'short-ship', 'pak-shing-paper': 'no-show' },
        extraCarts: [{ slug: 'harbor-roast', lines: [{ sku: 'beans-house-blend-1kg', qty: 10 }] }],
      }),
    );
    const types = events.map((e) => e.type);
    expect(types.filter((t) => t === 'held')).toHaveLength(3);
    expect(events.find((e) => e.type === 'agent-refused')).toMatchObject({ supplier: 'harbor-roast' });
    const settled = events.filter((e): e is Extract<RunEvent, { type: 'settled' }> => e.type === 'settled');
    expect(settled).toHaveLength(3);
    const done = events.at(-1) as Extract<RunEvent, { type: 'done' }>;
    expect(done).toMatchObject({ type: 'done', held: '0.360', paid: '0.280', returned: '0.080', refused: 1 });
  }, 180_000);

  it('a compromised agent signs a substituted cart; the chain refuses it and nothing is held', async () => {
    const events = await collect(
      runNight(deps, {
        stockNote: 'standing order',
        usePlanner: false,
        agentChecks: false,
        behaviours: { 'harbour-roast': 'substitute', 'kowloon-dairy': 'honest', 'pak-shing-paper': 'honest' },
      }),
    );
    const refusal = events.find((e) => e.type === 'chain-refused');
    expect(refusal).toMatchObject({ supplier: 'harbour-roast' });
    expect((refusal as { reason: string }).reason).toContain('line_not_allowed');
  }, 180_000);
});
