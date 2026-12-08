/**
 * Sets up the demo world on a Checkweigh deployment:
 *   1. registers the suppliers (and the arbiter) as ERC-8004 identities on QDay AgentIdentity,
 *   2. creates the café's hybrid (ECDSA + ML-DSA-65) Kernel account, registers its AP2 mandate and gives the
 *      purchasing agent a session-key permission bound to it — all in ONE owner user operation,
 *   3. funds gas and tUSD8.
 *
 *   MODE=local RPC_URL=http://127.0.0.1:8547 DEPLOYMENT=deployments/local.json pnpm bootstrap
 *   MODE=live  RPC_URL=https://rpc-test.qday.info DEPLOYMENT=deployments/aevum-testnet.json pnpm bootstrap
 *
 * Keys come from the environment (never from files in the repo): FACILITATOR_KEY, OWNER_KEY, OWNER_PQ_SEED,
 * AGENT_KEY, MERCHANT_BEANS_KEY, MERCHANT_MILK_KEY, MERCHANT_CUPS_KEY, MERCHANT_TRAP1_KEY, MERCHANT_TRAP2_KEY,
 * and TREASURY_KEY in live mode. Optional MANDATE_PERIOD / MANDATE_BUDGET / MANDATE_MAX_ORDERS / MANDATE_WINDOW override the café's
 * standing order. Writes <deployment>.fixture.json (addresses and ids only, no secrets).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEther,
  parseEventLogs,
  slice,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  AEVUM,
  aevum,
  buildUserOp,
  entryPointAbi,
  executeBatch,
  factoryCalldata,
  hybridInstallData,
  installPermissionCalldata,
  kernelAbi,
  kernelInitData,
  mandateId,
  mandatePolicyAbi,
  mandateRegistryAbi,
  packUserOp,
  pqKeyPairFromSeed,
  predictAccount,
  requiredPrefund,
  signOwnerUserOp,
  FRESH_ACCOUNT_VALIDATION_NONCE,
  type Deployment,
  type OpenMandate,
} from '@checkweigh/sdk';
import { ARBITER, CAFE, SUPPLIERS, cafeMandate, registrationUri } from '@checkweigh/demo';

const MODE = (process.env.MODE ?? 'local') as 'local' | 'live';
const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8547';
const DEPLOYMENT = process.env.DEPLOYMENT ?? (MODE === 'live' ? 'deployments/aevum-testnet.json' : 'deployments/local.json');
const APP_URL = process.env.APP_URL; // public base URL of the web app, used in supplier registration files
const CAFE_TUSD8 = BigInt(process.env.CAFE_TUSD8 ?? (MODE === 'live' ? '300000' : '2000000'));
const FIXTURE = DEPLOYMENT.replace(/\.json$/, '.fixture.json');
const TUSD8_WHALE: Address = '0x693E322361bdBC101F4028596e89aAcE407Bb09f';

const need = (name: string): Hex => {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v as Hex;
};

const chain = { ...aevum, rpcUrls: { default: { http: [RPC_URL] } } };
const pub = createPublicClient({ chain, transport: http(RPC_URL) });
const walletFor = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(RPC_URL) });
const d = JSON.parse(readFileSync(DEPLOYMENT, 'utf8')) as Deployment;

const erc20 = parseAbi(['function transfer(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)']);
const identityAbi = parseAbi([
  'function register(string agentURI) returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]);

async function fundGas(to: Address, min: bigint) {
  const bal = await pub.getBalance({ address: to });
  if (bal >= min) return;
  if (MODE === 'local') {
    await pub.request({ method: 'anvil_setBalance' as never, params: [to, `0x${(min * 2n).toString(16)}`] as never });
    return;
  }
  const treasury = walletFor(need('TREASURY_KEY'));
  const hash = await treasury.sendTransaction({ to, value: min * 2n - bal });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`  gas → ${to}: ${hash}`);
}

async function fundTusd8(to: Address, target: bigint) {
  const bal = await pub.readContract({ address: AEVUM.tUSD8, abi: erc20, functionName: 'balanceOf', args: [to] });
  if (bal >= target) return;
  const amount = target - bal;
  if (MODE === 'local') {
    await pub.request({ method: 'anvil_impersonateAccount' as never, params: [TUSD8_WHALE] as never });
    const hash = (await pub.request({
      method: 'eth_sendTransaction' as never,
      params: [
        {
          from: TUSD8_WHALE,
          to: AEVUM.tUSD8,
          data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [to, amount] }),
        },
      ] as never,
    })) as Hex;
    await pub.waitForTransactionReceipt({ hash });
    return;
  }
  const treasury = walletFor(need('TREASURY_KEY'));
  const hash = await treasury.writeContract({ address: AEVUM.tUSD8, abi: erc20, functionName: 'transfer', args: [to, amount] });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`  tUSD8 ${amount} → ${to}: ${hash}`);
}

interface Fixture {
  chainId: number;
  mode: string;
  deployment: string;
  suppliers: Record<string, { name: string; agentId: string; wallet: Address; onMandate: boolean; registerTx?: Hex }>;
  arbiter?: { name: string; agentId: string; wallet: Address };
  cafe?: {
    name: string;
    account: Address;
    owner: Address;
    pqPublicKeyHash: Hex;
    agent: Address;
    permissionId: Hex;
    mandateId: Hex;
    mandate: Record<string, unknown>;
    setupUserOpTx: Hex;
  };
}

async function registerIdentity(key: Hex, uri: string): Promise<{ id: bigint; tx: Hex }> {
  const w = walletFor(key);
  await fundGas(w.account.address, parseEther('0.002'));
  const hash = await w.writeContract({ address: AEVUM.agentIdentity, abi: identityAbi, functionName: 'register', args: [uri] });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  const minted = parseEventLogs({ abi: identityAbi, eventName: 'Transfer', logs: receipt.logs }).find(
    (l) => l.address.toLowerCase() === AEVUM.agentIdentity.toLowerCase(),
  );
  if (!minted) throw new Error('no identity minted');
  return { id: minted.args.tokenId, tx: hash };
}

async function main() {
  const fixture: Fixture = existsSync(FIXTURE)
    ? JSON.parse(readFileSync(FIXTURE, 'utf8'))
    : { chainId: chain.id, mode: MODE, deployment: DEPLOYMENT, suppliers: {} };

  // 1. supplier identities (idempotent: reuse ids the fixture already holds if still owned by the same wallet)
  for (const s of SUPPLIERS) {
    const key = need(s.keyEnv);
    const wallet = privateKeyToAccount(key).address;
    const known = fixture.suppliers[s.slug];
    if (known) {
      const owner = await pub
        .readContract({ address: AEVUM.agentIdentity, abi: identityAbi, functionName: 'ownerOf', args: [BigInt(known.agentId)] })
        .catch(() => undefined);
      if (owner?.toLowerCase() === wallet.toLowerCase()) continue;
    }
    const uri = registrationUri(s.name, s.description, APP_URL ? `${APP_URL}/api/merchants/${s.slug}` : undefined);
    const { id, tx } = await registerIdentity(key, uri);
    fixture.suppliers[s.slug] = { name: s.name, agentId: id.toString(), wallet, onMandate: s.onMandate, registerTx: tx };
    console.log(`identity ${s.name} = #${id} (${tx})`);
  }
  if (!fixture.arbiter) {
    const key = need(ARBITER.keyEnv);
    const { id } = await registerIdentity(key, registrationUri(ARBITER.name, 'Settles count-in disputes for Checkweigh mandates that name it.'));
    fixture.arbiter = { name: ARBITER.name, agentId: id.toString(), wallet: privateKeyToAccount(key).address };
    console.log(`identity ${ARBITER.name} = #${id}`);
  }
  writeFileSync(FIXTURE, JSON.stringify(fixture, null, 2));

  // 2. the café: hybrid Kernel account + mandate + agent permission, one owner user operation
  const relayer = walletFor(need('FACILITATOR_KEY'));
  await fundGas(relayer.account.address, parseEther('0.05'));
  const owner = privateKeyToAccount(need('OWNER_KEY'));
  const pq = pqKeyPairFromSeed(need('OWNER_PQ_SEED'));
  const agent = privateKeyToAccount(need('AGENT_KEY')).address;
  const initData = kernelInitData(d.hybridValidator, hybridInstallData(owner.address, pq.publicKey));
  const account = await predictAccount(pub, initData, CAFE.accountSalt);

  if (fixture.cafe && fixture.cafe.account === account) {
    const active = await pub.readContract({
      address: d.mandateRegistry,
      abi: mandateRegistryAbi,
      functionName: 'isActive',
      args: [fixture.cafe.mandateId],
    });
    if (active && !process.env.NEW_MANDATE) {
      console.log(`café ready: ${account}, mandate ${fixture.cafe.mandateId}`);
      await fundTusd8(account, CAFE_TUSD8);
      return;
    }
  }

  const block = await pub.getBlock();
  const payees = SUPPLIERS.filter((s) => s.onMandate).map((s) => BigInt(fixture.suppliers[s.slug].agentId));
  // optional overrides, e.g. a demo mandate that renews daily so visitors don't exhaust a weekly limit
  const overrides: Partial<OpenMandate> = {
    ...(process.env.MANDATE_PERIOD ? { period: Number(process.env.MANDATE_PERIOD) } : {}),
    ...(process.env.MANDATE_BUDGET ? { budget: BigInt(process.env.MANDATE_BUDGET) } : {}),
    ...(process.env.MANDATE_MAX_ORDERS ? { maxOrdersPerPeriod: Number(process.env.MANDATE_MAX_ORDERS) } : {}),
    ...(process.env.MANDATE_WINDOW ? { acceptanceWindow: Number(process.env.MANDATE_WINDOW) } : {}),
  };
  const mandate: OpenMandate = cafeMandate({
    account,
    agent,
    payees,
    now: Number(block.timestamp),
    arbiterId: BigInt(fixture.arbiter!.agentId),
    overrides,
  });
  const mid = mandateId(mandate);
  const permissionId = slice(mid, 0, 4);
  const deployed = (await pub.getCode({ address: account }))?.length ? true : false;
  const configNonce = deployed
    ? await pub.readContract({ address: account, abi: kernelAbi, functionName: 'currentNonce' })
    : FRESH_ACCOUNT_VALIDATION_NONCE;

  const callData = executeBatch([
    {
      target: d.mandateRegistry,
      value: 0n,
      callData: encodeFunctionData({ abi: mandateRegistryAbi, functionName: 'register', args: [mandate] }),
    },
    {
      target: account,
      value: 0n,
      callData: installPermissionCalldata({ permissionId, policy: d.mandatePolicy, policyData: mid, agent, configNonce }),
    },
  ]);
  const gasPrice = await pub.getGasPrice();
  const op = buildUserOp({
    sender: account,
    nonce: await pub.readContract({ address: AEVUM.entryPoint, abi: entryPointAbi, functionName: 'getNonce', args: [account, 0n] }),
    callData,
    factory: deployed ? undefined : AEVUM.kernelFactory,
    factoryData: deployed ? undefined : factoryCalldata(initData, CAFE.accountSalt),
    maxFeePerGas: gasPrice,
  });
  await fundGas(account, requiredPrefund(op) + parseEther('0.005'));
  await fundTusd8(account, CAFE_TUSD8);
  const signed = await signOwnerUserOp(op, { ecdsa: (hash) => owner.sign({ hash }), pqSecretKey: pq.secretKey });
  const hash = await relayer.writeContract({
    address: AEVUM.entryPoint,
    abi: entryPointAbi,
    functionName: 'handleOps',
    args: [[packUserOp(signed)], relayer.account.address],
    gas: 22_000_000n,
  });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: entryPointAbi, eventName: 'UserOperationEvent', logs: receipt.logs })[0];
  if (!ev?.args.success) throw new Error(`setup user operation failed: ${hash}`);
  const bound = await pub.readContract({
    address: d.mandatePolicy,
    abi: mandatePolicyAbi,
    functionName: 'mandateOf',
    args: [account, `${permissionId}${'0'.repeat(56)}` as Hex],
  });
  if (bound !== mid) throw new Error('permission not bound to the mandate');

  fixture.cafe = {
    name: CAFE.name,
    account,
    owner: owner.address,
    pqPublicKeyHash: (await pub.readContract({
      address: d.hybridValidator,
      abi: parseAbi(['function pkHashOf(address) view returns (bytes32)']),
      functionName: 'pkHashOf',
      args: [account],
    })) as Hex,
    agent,
    permissionId,
    mandateId: mid,
    mandate: JSON.parse(JSON.stringify(mandate, (_, v) => (typeof v === 'bigint' ? v.toString() : v))),
    setupUserOpTx: hash,
  };
  writeFileSync(FIXTURE, JSON.stringify(fixture, null, 2));
  console.log(`café account ${account} · mandate ${mid} · permission ${permissionId} · setup ${hash} (gas ${receipt.gasUsed})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
