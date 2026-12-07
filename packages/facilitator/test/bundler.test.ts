/**
 * The owner's hybrid-signed user operations through the bundler, driven by viem's own bundler client over HTTP,
 * on the local Aevum fork (see fork.ts). The owner revokes the café's mandate at dawn.
 */
import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import { encodeFunctionData, http, parseEther, size, type Hex } from 'viem';
import { createBundlerClient, entryPoint07Abi, toSmartAccount } from 'viem/account-abstraction';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  AEVUM,
  entryPointAbi,
  executeBatch,
  executeSingle,
  mandateRegistryAbi,
  pqKeyPairFromSeed,
  signOwnerUserOp,
  userOpHash,
  type UserOp,
} from '@checkweigh/sdk';
import { createBundler, HYBRID_STUB_SIGNATURE } from '../src/index.js';
import { forkSuite, loadWorld, revert, snapshot, type World } from './fork.js';

forkSuite('bundler: hybrid owner operations through viem createBundlerClient', () => {
  let w: World;
  let server: ServerType;
  let url: string;
  let snap: Hex;

  beforeAll(async () => {
    w = loadWorld();
    const app = createBundler({ rpcUrl: w.rpc, relayerKey: w.relayerKey });
    server = await new Promise<ServerType>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(async () => {
    snap = await snapshot(w);
  });
  afterEach(async () => {
    await revert(w, snap);
  });

  /** The café's Kernel account as a viem SmartAccount whose owner signs with ECDSA + ML-DSA-65. */
  async function cafeAccount(opts: { ecdsaOnly?: boolean } = {}) {
    const owner = privateKeyToAccount(w.ownerKey);
    const pq = pqKeyPairFromSeed(w.ownerPqSeed);
    return toSmartAccount({
      client: w.client,
      entryPoint: { abi: entryPoint07Abi, address: AEVUM.entryPoint, version: '0.7' },
      getAddress: async () => w.fixture.cafe.account,
      encodeCalls: async (calls) =>
        calls.length === 1
          ? executeSingle({ target: calls[0].to, value: calls[0].value ?? 0n, callData: calls[0].data ?? '0x' })
          : executeBatch(calls.map((c) => ({ target: c.to, value: c.value ?? 0n, callData: c.data ?? '0x' }))),
      getFactoryArgs: async () => ({ factory: undefined, factoryData: undefined }),
      // root-validator nonce lane, whatever key viem proposes
      getNonce: () =>
        w.client.readContract({
          address: AEVUM.entryPoint,
          abi: entryPointAbi,
          functionName: 'getNonce',
          args: [w.fixture.cafe.account, 0n],
        }),
      getStubSignature: async () => HYBRID_STUB_SIGNATURE,
      signMessage: async () => {
        throw new Error('not used');
      },
      signTypedData: async () => {
        throw new Error('not used');
      },
      signUserOperation: async (op) => {
        const full = { ...op, sender: w.fixture.cafe.account } as UserOp;
        if (opts.ecdsaOnly) return owner.sign({ hash: userOpHash(full) });
        return (await signOwnerUserOp(full, { ecdsa: (hash) => owner.sign({ hash }), pqSecretKey: pq.secretKey }))
          .signature;
      },
    });
  }

  const bundlerClient = () =>
    createBundlerClient({
      client: w.client,
      transport: http(url),
      userOperation: {
        async estimateFeesPerGas({ bundlerClient }) {
          const p = (await bundlerClient.request({ method: 'pimlico_getUserOperationGasPrice' as never })) as {
            standard: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex };
          };
          return {
            maxFeePerGas: BigInt(p.standard.maxFeePerGas),
            maxPriorityFeePerGas: BigInt(p.standard.maxPriorityFeePerGas),
          };
        },
      },
    });

  const revokeCall = () => ({
    to: w.d.mandateRegistry,
    data: encodeFunctionData({ abi: mandateRegistryAbi, functionName: 'revoke', args: [w.fixture.cafe.mandateId] }),
  });

  const isActive = () =>
    w.client.readContract({
      address: w.d.mandateRegistry,
      abi: mandateRegistryAbi,
      functionName: 'isActive',
      args: [w.fixture.cafe.mandateId],
    });

  it('sends a hybrid-signed revoke and reports it like any ERC-4337 bundler', async () => {
    await w.client.request({
      method: 'anvil_setBalance' as never,
      params: [w.fixture.cafe.account, `0x${parseEther('1').toString(16)}`] as never,
    });
    const bundler = bundlerClient();
    expect(await bundler.getChainId()).toBe(44005);
    expect(await bundler.getSupportedEntryPoints()).toEqual([AEVUM.entryPoint]);
    expect(await isActive()).toBe(true);

    const account = await cafeAccount();
    const hash = await bundler.sendUserOperation({ account, calls: [revokeCall()] });
    const receipt = await bundler.waitForUserOperationReceipt({ hash, pollingInterval: 250, timeout: 60_000 });
    expect(receipt.success).toBe(true);
    expect(receipt.sender.toLowerCase()).toBe(w.fixture.cafe.account.toLowerCase());
    expect(receipt.receipt.status).toBe('success');
    expect(receipt.logs.some((l) => l.address.toLowerCase() === w.d.mandateRegistry.toLowerCase())).toBe(true);
    expect(await isActive()).toBe(false);

    const sent = await bundler.getUserOperation({ hash });
    expect(sent.transactionHash).toBe(receipt.receipt.transactionHash);
    expect(sent.userOperation.sender.toLowerCase()).toBe(w.fixture.cafe.account.toLowerCase());
    expect(size(sent.userOperation.signature)).toBe(65 + 3309);
  });

  it('refuses an owner operation signed with ECDSA alone, with the EntryPoint reason', async () => {
    const bundler = bundlerClient();
    const account = await cafeAccount({ ecdsaOnly: true });
    await expect(bundler.sendUserOperation({ account, calls: [revokeCall()] })).rejects.toThrow(/AA24 signature error/);
    expect(await isActive()).toBe(true);
  });
});
