/** View models shared by server and client. Amounts are tUSD8 base units as decimal strings. */

export interface SupplierView {
  slug: string;
  name: string;
  agentId: string;
  wallet: string;
  onMandate: boolean;
  registerTx?: string;
  description?: string;
}

export interface MandateLineView {
  sku: string;
  skuHex: string;
  /** short name used in the sentence: "house beans" */
  item: string;
  unitOne: string;
  unitMany: string;
  maxQty: number;
  maxUnitPrice: string;
}

export interface MandateView {
  id: string;
  account: string;
  agent: string;
  payees: SupplierView[];
  lines: MandateLineView[];
  maxPerOrder: string;
  budget: string;
  period: number;
  maxOrders: number;
  notBefore: number;
  expiresAt: number;
  days: number;
  acceptanceWindow: number;
}

export interface CartLineView {
  sku: string;
  item: string;
  unitOne: string;
  unitMany: string;
  qty: number;
  unitPrice: string;
}

export interface CartView {
  key: string;
  supplier: string;
  supplierName: string;
  agentId: string;
  lines: CartLineView[];
  total: string;
  /** clock time on the demo night (landing illustration only) */
  time?: string;
  /** what makes this cart different, in words */
  note?: string;
}

export interface ContractView {
  key: string;
  name: string;
  address: string;
  role: string;
  ours: boolean;
}

export interface CafeView {
  name: string;
  account: string;
  owner: string;
  agent: string;
  pqPublicKeyHash: string;
  permissionId: string;
  setupUserOpTx: string;
}

export interface StaticWorld {
  mode: 'live' | 'local';
  chainId: number;
  explorer: string;
  cafe: CafeView;
  mandate: MandateView;
  suppliers: SupplierView[];
  contracts: ContractView[];
  hybridValidator: string;
  mandateRegistry: string;
  ap2: { checkout: unknown; payment: unknown };
}

export type HoldStatus = 'held' | 'counted-in' | 'part-paid' | 'settled' | 'released';

export interface ActivityView {
  paymentInfoHash: string;
  supplier?: string;
  supplierName: string;
  amount: string;
  holdTx: string;
  holdBlock: string;
  captured: string;
  released: string;
  status: HoldStatus;
  closeTx?: string;
  fillRate?: number;
}

export interface LiveState extends StaticWorld {
  block: string;
  chainTime: number;
  balance: string;
  live: {
    active: boolean;
    budgetLeft: string;
    ordersLeft: number;
  };
  fillRates: Record<string, { count: number; average: number } | undefined>;
  activity: ActivityView[];
  planner: boolean;
  signer: { ready: boolean; missing: string[] };
  deliverySeconds: number;
}
