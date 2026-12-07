/**
 * Shared on-chain helpers for scripts: clients, funding (anvil cheats locally, a treasury key live),
 * and submitting a hybrid-signed owner user operation straight to the EntryPoint.
 */
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  AEVUM,
  aevum,
  buildUserOp,
  entryPointAbi,
  packUserOp,
  requiredPrefund,
  signOwnerUserOp,
  type UserOp,
} from '@checkweigh/sdk';

export type Mode = 'local' | 'live';
export const TUSD8_WHALE: Address = '0x693E322361bdBC101F4028596e89aAcE407Bb09f';
export const erc20Abi = parseAbi([
  'function transfer(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);

export function env(name: string): Hex {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v as Hex;
}

export function clients(rpcUrl: string) {
  const chain = { ...aevum, rpcUrls: { default: { http: [rpcUrl] } } };
  const pub = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
  const wallet = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(rpcUrl) });
  return { chain, pub, wallet };
}

export async function tusd8Balance(pub: PublicClient, who: Address): Promise<bigint> {
  return pub.readContract({ address: AEVUM.tUSD8, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
}

export async function fundGas(c: ReturnType<typeof clients>, mode: Mode, to: Address, min: bigint, treasuryKey?: Hex) {
  const bal = await c.pub.getBalance({ address: to });
  if (bal >= min) return;
  if (mode === 'local') {
    await c.pub.request({ method: 'anvil_setBalance' as never, params: [to, `0x${(min * 2n).toString(16)}`] as never });
    return;
  }
  if (!treasuryKey) throw new Error('TREASURY_KEY needed to fund gas live');
  const hash = await c.wallet(treasuryKey).sendTransaction({ to, value: min * 2n - bal });
  await c.pub.waitForTransactionReceipt({ hash });
}

/** Top `to` up to `target` tUSD8 base units. */
export async function fundTusd8(c: ReturnType<typeof clients>, mode: Mode, to: Address, target: bigint, treasuryKey?: Hex) {
  const bal = await tusd8Balance(c.pub, to);
  if (bal >= target) return;
  const amount = target - bal;
  if (mode === 'local') {
    await c.pub.request({ method: 'anvil_impersonateAccount' as never, params: [TUSD8_WHALE] as never });
    const hash = (await c.pub.request({
      method: 'eth_sendTransaction' as never,
      params: [
        { from: TUSD8_WHALE, to: AEVUM.tUSD8, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] }) },
      ] as never,
    })) as Hex;
    await c.pub.waitForTransactionReceipt({ hash });
    return;
  }
  if (!treasuryKey) throw new Error('TREASURY_KEY needed to fund tUSD8 live');
  const hash = await c.wallet(treasuryKey).writeContract({
    address: AEVUM.tUSD8,
    abi: erc20Abi,
    functionName: 'transfer',
    args: [to, amount],
  });
  await c.pub.waitForTransactionReceipt({ hash });
}

/** Build, hybrid-sign and submit an owner user operation via EntryPoint.handleOps from the relayer. */
export async function sendOwnerOp(
  c: ReturnType<typeof clients>,
  args: {
    relayerKey: Hex;
    ownerKey: Hex;
    pqSecretKey: Uint8Array;
    sender: Address;
    callData: Hex;
    factory?: Address;
    factoryData?: Hex;
    mode: Mode;
    treasuryKey?: Hex;
  },
): Promise<{ hash: Hex; gasUsed: bigint; op: UserOp }> {
  const relayer = c.wallet(args.relayerKey);
  const owner = privateKeyToAccount(args.ownerKey);
  const op = buildUserOp({
    sender: args.sender,
    nonce: await c.pub.readContract({ address: AEVUM.entryPoint, abi: entryPointAbi, functionName: 'getNonce', args: [args.sender, 0n] }),
    callData: args.callData,
    factory: args.factory,
    factoryData: args.factoryData,
    maxFeePerGas: await c.pub.getGasPrice(),
  });
  await fundGas(c, args.mode, args.sender, requiredPrefund(op) + 5_000_000_000_000_000n, args.treasuryKey);
  const signed = await signOwnerUserOp(op, { ecdsa: (hash) => owner.sign({ hash }), pqSecretKey: args.pqSecretKey });
  const hash = await relayer.writeContract({
    address: AEVUM.entryPoint,
    abi: entryPointAbi,
    functionName: 'handleOps',
    args: [[packUserOp(signed)], relayer.account.address],
    gas: 22_000_000n,
  });
  const receipt = await c.pub.waitForTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: entryPointAbi, eventName: 'UserOperationEvent', logs: receipt.logs })[0];
  if (!ev?.args.success) throw new Error(`owner user operation failed: ${hash}`);
  return { hash, gasUsed: receipt.gasUsed, op: signed };
}

/** Advance chain time on a local fork (no-op live: callers wait instead). */
export async function warp(c: ReturnType<typeof clients>, mode: Mode, seconds: number) {
  if (mode === 'local') {
    await c.pub.request({ method: 'evm_increaseTime' as never, params: [seconds] as never });
    await c.pub.request({ method: 'evm_mine' as never, params: [] as never });
    return;
  }
  await new Promise((r) => setTimeout(r, seconds * 1000));
}
