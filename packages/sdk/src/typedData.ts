import type { Address } from 'viem';
import { AEVUM } from './chain.js';

/** EIP-712 types mirroring contracts/src/mandates/MandateTypes.sol */
export const openMandateTypes = {
  OpenMandate: [
    { name: 'account', type: 'address' },
    { name: 'agent', type: 'address' },
    { name: 'payees', type: 'uint256[]' },
    { name: 'lines', type: 'LineRule[]' },
    { name: 'maxPerOrder', type: 'uint96' },
    { name: 'budget', type: 'uint96' },
    { name: 'period', type: 'uint32' },
    { name: 'maxOrdersPerPeriod', type: 'uint16' },
    { name: 'notBefore', type: 'uint48' },
    { name: 'expiresAt', type: 'uint48' },
    { name: 'acceptanceWindow', type: 'uint32' },
    { name: 'arbiterId', type: 'uint256' },
    { name: 'salt', type: 'bytes32' },
  ],
  LineRule: [
    { name: 'sku', type: 'bytes32' },
    { name: 'maxQty', type: 'uint32' },
    { name: 'maxUnitPrice', type: 'uint96' },
  ],
} as const;

export const checkoutTypes = {
  Checkout: [
    { name: 'merchantId', type: 'uint256' },
    { name: 'orderRef', type: 'bytes32' },
    { name: 'lines', type: 'Line[]' },
    { name: 'total', type: 'uint96' },
    { name: 'deliverBy', type: 'uint48' },
    { name: 'expiresAt', type: 'uint48' },
  ],
  Line: [
    { name: 'sku', type: 'bytes32' },
    { name: 'qty', type: 'uint32' },
    { name: 'unitPrice', type: 'uint96' },
  ],
} as const;

export const paymentMandateTypes = {
  PaymentMandate: [
    { name: 'mandateId', type: 'bytes32' },
    { name: 'checkoutHash', type: 'bytes32' },
    { name: 'payeeId', type: 'uint256' },
    { name: 'amount', type: 'uint96' },
    { name: 'issuedAt', type: 'uint48' },
  ],
} as const;

export const goodsReceiptTypes = {
  GoodsReceipt: [
    { name: 'paymentInfoHash', type: 'bytes32' },
    { name: 'receivedQty', type: 'uint32[]' },
    { name: 'seq', type: 'uint16' },
  ],
} as const;

export const disputeTypes = {
  Dispute: [
    { name: 'paymentInfoHash', type: 'bytes32' },
    { name: 'reason', type: 'bytes32' },
  ],
} as const;

/** x402 auth-capture receiver-authorizer types (v1.1 escrow). */
export const captureTypes = {
  Capture: [
    { name: 'paymentInfoHash', type: 'bytes32' },
    { name: 'amount', type: 'uint256' },
    { name: 'feeAmount', type: 'uint256' },
    { name: 'feeReceiver', type: 'address' },
    { name: 'expectedCapturableAmount', type: 'uint256' },
    { name: 'expectedRefundableAmount', type: 'uint256' },
  ],
} as const;

export const voidTypes = { Void: [{ name: 'paymentInfoHash', type: 'bytes32' }] } as const;

export const chargeTypes = {
  Charge: [
    { name: 'paymentInfoHash', type: 'bytes32' },
    { name: 'amount', type: 'uint256' },
    { name: 'tokenCollector', type: 'address' },
    { name: 'collectorDataHash', type: 'bytes32' },
    { name: 'feeAmount', type: 'uint256' },
    { name: 'feeReceiver', type: 'address' },
  ],
} as const;

export const paymentInfoTypes = {
  PaymentInfo: [
    { name: 'operator', type: 'address' },
    { name: 'payer', type: 'address' },
    { name: 'receiver', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'maxAmount', type: 'uint120' },
    { name: 'preApprovalExpiry', type: 'uint48' },
    { name: 'authorizationExpiry', type: 'uint48' },
    { name: 'refundExpiry', type: 'uint48' },
    { name: 'minFeeBps', type: 'uint16' },
    { name: 'maxFeeBps', type: 'uint16' },
    { name: 'feeReceiver', type: 'address' },
    { name: 'salt', type: 'uint256' },
  ],
} as const;

export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

export const checkweighDomain = (mandateRegistry: Address, chainId: number = AEVUM.chainId) =>
  ({ name: 'Checkweigh', version: '1', chainId, verifyingContract: mandateRegistry }) as const;

export const receiptsDomain = (goodsReceipt: Address, chainId: number = AEVUM.chainId) =>
  ({ name: 'Checkweigh Receipts', version: '1', chainId, verifyingContract: goodsReceipt }) as const;

export const operatorDomain = (operator: Address, chainId: number = AEVUM.chainId) =>
  ({ name: 'x402 Auth Capture Operator', version: '1', chainId, verifyingContract: operator }) as const;

export const tusd8Domain = (chainId: number = AEVUM.chainId) =>
  ({ ...AEVUM.tUSD8Domain, chainId, verifyingContract: AEVUM.tUSD8 }) as const;
