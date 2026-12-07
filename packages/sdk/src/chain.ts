import { defineChain, type Address, type Hex } from 'viem';

/** QDay Aevum testnet (chain 44005). */
export const aevum = defineChain({
  id: 44005,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc-test.qday.info'] } },
  blockExplorers: { default: { name: 'Aevum Explorer', url: 'https://explorer-test.qday.info' } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
  testnet: true,
});

/** Contracts that already live on Aevum (deployed by QDay or canonical deployers). */
export const AEVUM = {
  chainId: 44005,
  network: 'eip155:44005',
  tUSD8: '0x456569838f1d43009A91ebA4263147Afd7233483',
  tUSD8Decimals: 6,
  tUSD8Domain: { name: 'tUSD8', version: '2' },
  entryPoint: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
  kernelFactory: '0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419',
  kernelImplementation: '0xBAC849bB641841b44E965fB01A4Bf5F074f84b4D',
  ecdsaValidator: '0x845ADb2C711129d4f3966735eD98a9F09fC4cE57',
  ecdsaSigner: '0x6A6F069E2a08c2468e7724Ab3250CdBFBA14D4FF',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  agentIdentity: '0xF45E7f39Caba1d2055f613970575a7e7069636Be',
  /** eth_getLogs on the public RPC accepts at most this many blocks per query */
  maxLogRange: 1000n,
} as const satisfies Record<string, unknown>;

/** Checkweigh's own deployment (see deployments/aevum-testnet.json). */
export interface Deployment {
  chainId: number;
  startBlock: number;
  feeReceiver: Address;
  mldsa65Verifier: Address;
  hybridValidator: Address;
  authCaptureEscrow: Address;
  erc3009Collector: Address;
  mandateRegistry: Address;
  goodsReceipt: Address;
  checkweighPolicy: Address;
  reputationRegistry: Address;
  checkweighOperator: Address;
  mandatePolicy: Address;
}

export const explorer = {
  tx: (hash: Hex) => `https://explorer-test.qday.info/tx/${hash}`,
  address: (address: Address) => `https://explorer-test.qday.info/address/${address}`,
};

/** tUSD8 base units → display string ("1.60"). */
export function formatTusd8(amount: bigint, digits = 2): string {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').slice(0, digits);
  return `${neg ? '-' : ''}${whole}${digits > 0 ? `.${frac}` : ''}`;
}

/** "1.60" → base units. */
export function parseTusd8(value: string): bigint {
  const [w, f = ''] = value.trim().split('.');
  return BigInt(w || '0') * 1_000_000n + BigInt((f + '000000').slice(0, 6));
}
