import 'server-only';
import { createWalletClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { AEVUM, aevum } from '@checkweigh/sdk';
import { SUPPLIERS } from '@checkweigh/demo';
import { publicClient, world } from './config';
import { erc20Abi } from './state';

export interface RecycleEntry {
  supplier: string;
  name: string;
  amount: string;
  transaction?: Hex;
  skipped?: string;
}

/**
 * Demo upkeep, not part of the protocol: the simulated suppliers send what they were paid back to the café, so the
 * next visitor finds the same float. Each transfer is best-effort; a failure is reported and skipped.
 */
export async function recycleToCafe(): Promise<RecycleEntry[]> {
  const w = world();
  const client = publicClient();
  const token = (w.deployment.tUSD8 ?? AEVUM.tUSD8) as Hex;
  const chain = { ...aevum, id: w.deployment.chainId, rpcUrls: { default: { http: [w.rpcUrl] } } };
  const out: RecycleEntry[] = [];
  for (const s of SUPPLIERS) {
    const key = process.env[s.keyEnv] as Hex | undefined;
    const f = w.fixture.suppliers[s.slug];
    if (!key || !f) continue;
    try {
      const account = privateKeyToAccount(key);
      const balance = await client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
      if (balance === 0n) continue;
      const gas = await client.getBalance({ address: account.address });
      if (gas === 0n) {
        out.push({ supplier: s.slug, name: f.name, amount: balance.toString(), skipped: 'no gas in the supplier wallet' });
        continue;
      }
      const wallet = createWalletClient({ account, chain, transport: http(w.rpcUrl) });
      const hash = await wallet.writeContract({
        address: token,
        abi: erc20Abi,
        functionName: 'transfer',
        args: [w.fixture.cafe.account, balance],
        gas: 120_000n,
      });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000, pollingInterval: 1_000 });
      if (receipt.status === 'success') out.push({ supplier: s.slug, name: f.name, amount: balance.toString(), transaction: hash });
      else out.push({ supplier: s.slug, name: f.name, amount: balance.toString(), transaction: hash, skipped: 'transfer reverted' });
    } catch (err) {
      console.error('[recycle]', s.slug, err);
      out.push({ supplier: s.slug, name: f.name, amount: '0', skipped: 'transfer failed' });
    }
  }
  return out;
}
