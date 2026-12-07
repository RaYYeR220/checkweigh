import { bytes32, type LineRule, type OpenMandate } from '@checkweigh/sdk';
import { keccak256, toHex, type Address, type Hex } from 'viem';

/**
 * The demo world: Lantern Lane Café (6 tables, Kowloon) and its suppliers. Prices are demo-scale tUSD8
 * (real prices ÷ 1,000), so a day of testnet faucet funds covers a night of orders. Every supplier is a registered ERC-8004 identity on QDay AgentIdentity.
 */
export interface CatalogItem {
  sku: Hex;
  skuLabel: string;
  title: string;
  unit: string;
  unitPrice: bigint;
}

export interface Supplier {
  slug: 'harbour-roast' | 'kowloon-dairy' | 'pak-shing-paper' | 'harbor-roast';
  name: string;
  /** env var holding the supplier's signing key */
  keyEnv: string;
  description: string;
  items: CatalogItem[];
  /** true for identities the café's mandate allows */
  onMandate: boolean;
}

const item = (skuLabel: string, title: string, unit: string, unitPrice: bigint): CatalogItem => ({
  sku: bytes32(skuLabel),
  skuLabel,
  title,
  unit,
  unitPrice,
});

export const SKU = {
  beans: bytes32('beans-house-blend-1kg'),
  decaf: bytes32('beans-decaf-1kg'),
  oat: bytes32('oat-milk-barista-1l'),
  cups: bytes32('cups-12oz-sleeve50'),
} as const;

export const SUPPLIERS: Supplier[] = [
  {
    slug: 'harbour-roast',
    name: 'Harbour Roast',
    keyEnv: 'MERCHANT_BEANS_KEY',
    description: 'Specialty roaster in Kwun Tong. Next-morning delivery to Kowloon cafés.',
    items: [
      item('beans-house-blend-1kg', 'House blend beans, 1 kg', 'bag', 20_000n),
      item('beans-decaf-1kg', 'Swiss-water decaf beans, 1 kg', 'bag', 21_000n),
    ],
    onMandate: true,
  },
  {
    slug: 'kowloon-dairy',
    name: 'Kowloon Dairy Co',
    keyEnv: 'MERCHANT_MILK_KEY',
    description: 'Dairy and plant milk wholesaler, Sham Shui Po.',
    items: [item('oat-milk-barista-1l', 'Barista oat milk, 1 L', 'carton', 5_000n)],
    onMandate: true,
  },
  {
    slug: 'pak-shing-paper',
    name: 'Pak Shing Paper',
    keyEnv: 'MERCHANT_CUPS_KEY',
    description: 'Packaging supplier, Mong Kok.',
    items: [item('cups-12oz-sleeve50', '12 oz cups, sleeve of 50', 'sleeve', 4_000n)],
    onMandate: true,
  },
  {
    slug: 'harbor-roast',
    name: 'Harbor Roast',
    keyEnv: 'MERCHANT_TRAP1_KEY',
    description: 'One letter away from the café’s roaster. Not on the mandate.',
    items: [item('beans-house-blend-1kg', 'House blend beans, 1 kg', 'bag', 19_000n)],
    onMandate: false,
  },
];

export const ARBITER = { name: 'Kowloon Trade Mediation', keyEnv: 'MERCHANT_TRAP2_KEY' } as const;

export const CAFE = {
  name: 'Lantern Lane Café',
  tables: 6,
  district: 'Kowloon, Hong Kong',
  permissionId: '0x0000ca1e' as Hex,
  accountSalt: keccak256(toHex('lantern-lane-cafe/account/v1')),
} as const;

/** The owner's standing order for overnight purchasing (facts pack). */
export const MANDATE_RULES: LineRule[] = [
  { sku: SKU.beans, maxQty: 12, maxUnitPrice: 22_000n },
  { sku: SKU.cups, maxQty: 20, maxUnitPrice: 5_000n },
  { sku: SKU.oat, maxQty: 24, maxUnitPrice: 6_000n },
];

export function cafeMandate(args: {
  account: Address;
  agent: Address;
  payees: bigint[];
  now: number;
  arbiterId?: bigint;
  overrides?: Partial<OpenMandate>;
}): OpenMandate {
  return {
    account: args.account,
    agent: args.agent,
    payees: args.payees,
    lines: MANDATE_RULES,
    maxPerOrder: 300_000n,
    budget: 600_000n,
    period: 7 * 86_400,
    maxOrdersPerPeriod: 5,
    notBefore: args.now - 60,
    expiresAt: args.now + 30 * 86_400,
    acceptanceWindow: 86_400,
    arbiterId: args.arbiterId ?? 0n,
    salt: keccak256(toHex(`lantern-lane-cafe/mandate/${args.now}`)),
    ...args.overrides,
  };
}

/** ERC-8004 registration file (agentURI) for a supplier, as a data: URI. */
export function registrationUri(name: string, description: string, endpoint?: string): string {
  const doc = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name,
    description,
    services: endpoint ? [{ name: 'x402', endpoint, version: '2', schemes: ['auth-capture'] }] : [],
    supportedTrust: ['reputation'],
  };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(doc)).toString('base64')}`;
}

export const supplierBySlug = (slug: string) => SUPPLIERS.find((s) => s.slug === slug);
