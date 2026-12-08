/**
 * Moves a café account's tUSD8 to another address with one owner user operation (ECDSA + ML-DSA-65 signed),
 * e.g. to retire an account from an earlier deployment:
 *
 *   MODE=live RPC_URL=https://rpc-test.qday.info FIXTURE=deployments/aevum-testnet-v1.fixture.json TO=0x… pnpm sweep
 *
 * Keys from the environment: FACILITATOR_KEY (relays the operation), OWNER_KEY, OWNER_PQ_SEED, TREASURY_KEY (live gas).
 */
import { readFileSync } from 'node:fs';
import { encodeFunctionData, getAddress, type Address, type Hex } from 'viem';
import { AEVUM, executeSingle, pqKeyPairFromSeed } from '@checkweigh/sdk';
import { clients, erc20Abi, sendOwnerOp, tusd8Balance, type Mode } from './lib/ops.js';

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};

async function main() {
  const mode = (process.env.MODE ?? 'local') as Mode;
  const c = clients(need('RPC_URL'));
  const fixture = JSON.parse(readFileSync(need('FIXTURE'), 'utf8')) as { cafe: { account: Address } };
  const to = getAddress(need('TO'));
  const account = fixture.cafe.account;
  const balance = await tusd8Balance(c.pub, account);
  if (balance === 0n) {
    console.log(`${account} holds no tUSD8`);
    return;
  }
  const { hash, gasUsed } = await sendOwnerOp(c, {
    relayerKey: need('FACILITATOR_KEY') as Hex,
    ownerKey: need('OWNER_KEY') as Hex,
    pqSecretKey: pqKeyPairFromSeed(need('OWNER_PQ_SEED') as Hex).secretKey,
    sender: account,
    callData: executeSingle({
      target: AEVUM.tUSD8,
      value: 0n,
      callData: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, balance] }),
    }),
    mode,
    treasuryKey: process.env.TREASURY_KEY as Hex | undefined,
  });
  console.log(`moved ${balance} tUSD8 base units from ${account} to ${to}: ${hash} (gas ${gasUsed})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
