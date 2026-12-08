import 'server-only';
import { parseAbiItem, type Address, type Hex } from 'viem';
import { EXPLORER } from '../site';
import { publicClient, world } from './config';

/** Verified-source status of each contract on the Aevum explorer (Blockscout), read when the page is built. */
export async function verifiedOnExplorer(addresses: string[]): Promise<Record<string, boolean | undefined>> {
  if (world().mode !== 'live') return {};
  const out: Record<string, boolean | undefined> = {};
  await Promise.all(
    addresses.map(async (a) => {
      try {
        const res = await fetch(`${EXPLORER}/api/v2/smart-contracts/${a}`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return;
        const j = (await res.json()) as { is_verified?: boolean };
        out[a.toLowerCase()] = j.is_verified === true;
      } catch {
        // unknown: the page links to the explorer either way
      }
    }),
  );
  return out;
}

const accountDeployed = parseAbiItem(
  'event AccountDeployed(bytes32 indexed userOpHash, address indexed sender, address factory, address paymaster)',
);

/** The user operation that created the café's account: EntryPoint's AccountDeployed event, searched forward from the deployment. */
export async function accountCreationTx(): Promise<Hex | undefined> {
  const w = world();
  const client = publicClient();
  try {
    const latest = await client.getBlockNumber();
    let from = BigInt(w.deployment.startBlock ?? 0);
    for (let i = 0; i < 20 && from <= latest; i++) {
      const to = from + 999n > latest ? latest : from + 999n;
      const logs = await client.getLogs({
        address: w.deployment.entryPoint as Address,
        event: accountDeployed,
        args: { sender: w.fixture.cafe.account },
        fromBlock: from,
        toBlock: to,
      });
      if (logs.length) return logs[0].transactionHash ?? undefined;
      from = to + 1n;
    }
  } catch {
    // the page shows the mandate operation alone
  }
  return undefined;
}
