import type { Address, Hex } from 'viem';
import type { OpenMandate } from '@checkweigh/sdk';

/** The café section of a deployment fixture (written by scripts/bootstrap.ts), with bigints restored. */
export interface CafeFixture {
  account: Address;
  mandateId: Hex;
  permissionId: Hex;
  mandate: OpenMandate;
}

export function cafeFromFixture(fixture: { cafe: Record<string, any> }): CafeFixture {
  const m = fixture.cafe.mandate;
  return {
    account: fixture.cafe.account,
    mandateId: fixture.cafe.mandateId,
    permissionId: fixture.cafe.permissionId,
    mandate: {
      ...m,
      payees: m.payees.map((p: string) => BigInt(p)),
      lines: m.lines.map((l: { sku: Hex; maxQty: number; maxUnitPrice: string }) => ({ ...l, maxUnitPrice: BigInt(l.maxUnitPrice) })),
      maxPerOrder: BigInt(m.maxPerOrder),
      budget: BigInt(m.budget),
      arbiterId: BigInt(m.arbiterId),
    },
  };
}
