import { getUserOperationHash, toPackedUserOperation, type UserOperation } from 'viem/account-abstraction';
import type { Address, Hex } from 'viem';
import { AEVUM } from './chain.js';
import { hybridSignature, pqSign } from './pq.js';

export type UserOp = UserOperation<'0.7'>;

/** Gas for an owner operation: ML-DSA-65 verification alone is ~9.3M gas. */
export const OWNER_OP_GAS = {
  verificationGasLimit: 12_000_000n,
  verificationGasLimitWithDeploy: 14_000_000n,
  callGasLimit: 2_000_000n,
  preVerificationGas: 150_000n,
} as const;

export function buildUserOp(args: {
  sender: Address;
  nonce: bigint;
  callData: Hex;
  factory?: Address;
  factoryData?: Hex;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas?: bigint;
  verificationGasLimit?: bigint;
  callGasLimit?: bigint;
  preVerificationGas?: bigint;
}): UserOp {
  const deploying = Boolean(args.factory);
  return {
    sender: args.sender,
    nonce: args.nonce,
    factory: args.factory,
    factoryData: args.factoryData,
    callData: args.callData,
    callGasLimit: args.callGasLimit ?? OWNER_OP_GAS.callGasLimit,
    verificationGasLimit:
      args.verificationGasLimit ??
      (deploying ? OWNER_OP_GAS.verificationGasLimitWithDeploy : OWNER_OP_GAS.verificationGasLimit),
    preVerificationGas: args.preVerificationGas ?? OWNER_OP_GAS.preVerificationGas,
    maxFeePerGas: args.maxFeePerGas,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas ?? args.maxFeePerGas,
    signature: '0x',
  };
}

export const userOpHash = (op: UserOp, chainId: number = AEVUM.chainId): Hex =>
  getUserOperationHash({ chainId, entryPointAddress: AEVUM.entryPoint, entryPointVersion: '0.7', userOperation: op });

/**
 * Hybrid owner signature for a user operation: the classic key signs the userOpHash (raw or EIP-191),
 * the ML-DSA-65 key signs the same hash.
 */
export async function signOwnerUserOp(
  op: UserOp,
  signers: { ecdsa: (hash: Hex) => Promise<Hex>; pqSecretKey: Uint8Array },
  chainId: number = AEVUM.chainId,
): Promise<UserOp> {
  const h = userOpHash(op, chainId);
  const ecdsa = await signers.ecdsa(h);
  return { ...op, signature: hybridSignature(ecdsa, pqSign(signers.pqSecretKey, h)) };
}

export const packUserOp = (op: UserOp) => toPackedUserOperation(op);

/** Max cost the EntryPoint reserves from the account for this operation (wei). */
export const requiredPrefund = (op: UserOp): bigint =>
  (op.callGasLimit + op.verificationGasLimit + op.preVerificationGas) * op.maxFeePerGas;
