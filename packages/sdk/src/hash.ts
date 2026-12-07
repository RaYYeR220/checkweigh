import { encodeAbiParameters, hashStruct, hashTypedData, keccak256, toHex, zeroAddress, type Address, type Hex } from 'viem';
import { AEVUM } from './chain.js';
import {
  checkoutTypes,
  goodsReceiptTypes,
  openMandateTypes,
  paymentInfoTypes,
  paymentMandateTypes,
  receiveWithAuthorizationTypes,
  tusd8Domain,
} from './typedData.js';
import type { Checkout, OpenMandate, PaymentInfo, PaymentMandate } from './types.js';

/** mandateId: EIP-712 struct hash of the open mandate. */
export const mandateId = (m: OpenMandate): Hex =>
  hashStruct({ data: m, primaryType: 'OpenMandate', types: openMandateTypes });

/** transaction_id: struct hash of the checkout. */
export const checkoutHash = (c: Checkout): Hex => hashStruct({ data: c, primaryType: 'Checkout', types: checkoutTypes });

export const paymentMandateHash = (p: PaymentMandate): Hex =>
  hashStruct({ data: p, primaryType: 'PaymentMandate', types: paymentMandateTypes });

export const goodsReceiptHash = (paymentInfoHash: Hex, receivedQty: number[], seq: number): Hex =>
  hashStruct({ data: { paymentInfoHash, receivedQty, seq }, primaryType: 'GoodsReceipt', types: goodsReceiptTypes });

/** AuthCaptureEscrow.getHash: keccak256(abi.encode(chainId, escrow, keccak256(abi.encode(TYPEHASH, info)))). */
export function paymentInfoHash(pi: PaymentInfo, escrow: Address, chainId: number = AEVUM.chainId): Hex {
  const inner = hashStruct({ data: pi, primaryType: 'PaymentInfo', types: paymentInfoTypes });
  return keccak256(
    encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }], [BigInt(chainId), escrow, inner]),
  );
}

/** The EIP-3009 nonce: the payment's hash with the payer zeroed (x402 "signatureNonce"). */
export const signatureNonce = (pi: PaymentInfo, escrow: Address, chainId: number = AEVUM.chainId): Hex =>
  paymentInfoHash({ ...pi, payer: zeroAddress }, escrow, chainId);

export const SALT_BINDING_TYPEHASH = keccak256(
  toHex('x402AuthCaptureSaltBinding(address receiverAuthorizer,address policy,uint256 saltNonce)'),
);

/** PaymentInfo.salt committing the receiver authorizer and policy (x402 auth-capture salt binding). */
export function bindSalt(receiverAuthorizer: Address, policy: Address, saltNonce: bigint): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }],
        [SALT_BINDING_TYPEHASH, receiverAuthorizer, policy, saltNonce],
      ),
    ),
  );
}

/** 32-byte zero-padded hex spelling the x402 wire format requires for salt and saltNonce. */
export const toBytes32Hex = (value: bigint): Hex => toHex(value, { size: 32 });

/** The tUSD8 ReceiveWithAuthorization message the payer signs to fund a hold. */
export function fundingAuthorization(pi: PaymentInfo, collector: Address, escrow: Address, chainId: number = AEVUM.chainId) {
  return {
    from: pi.payer,
    to: collector,
    value: pi.maxAmount,
    validAfter: 0n,
    validBefore: BigInt(pi.preApprovalExpiry),
    nonce: signatureNonce(pi, escrow, chainId),
  } as const;
}

/** The digest of that authorization (what the Kernel account validates through ERC-1271). */
export function fundingDigest(pi: PaymentInfo, collector: Address, escrow: Address, chainId: number = AEVUM.chainId): Hex {
  return hashTypedData({
    domain: tusd8Domain(chainId),
    types: receiveWithAuthorizationTypes,
    primaryType: 'ReceiveWithAuthorization',
    message: fundingAuthorization(pi, collector, escrow, chainId),
  });
}
