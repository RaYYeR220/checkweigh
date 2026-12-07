import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { concat, bytesToHex, hexToBytes, size, type Hex } from 'viem';

/** FIPS 204 context string for owner signatures checked by HybridValidator. */
export const ROOT_CONTEXT = 'CHECKWEIGH-ROOT-v1';
export const MLDSA65_PUBLIC_KEY_BYTES = 1952;
export const MLDSA65_SIGNATURE_BYTES = 3309;

export interface PqKeyPair {
  publicKey: Hex;
  secretKey: Uint8Array;
}

/** ML-DSA-65 key pair from a 32-byte seed (keep the seed secret; it is the key). */
export function pqKeyPairFromSeed(seed: Hex): PqKeyPair {
  const { publicKey, secretKey } = ml_dsa65.keygen(hexToBytes(seed));
  return { publicKey: bytesToHex(publicKey), secretKey };
}

/** Pure ML-DSA-65 over a 32-byte digest with the root context. Hedged unless `deterministic`. */
export function pqSign(secretKey: Uint8Array, digest: Hex, opts: { deterministic?: boolean; context?: string } = {}): Hex {
  const sig = ml_dsa65.sign(hexToBytes(digest), secretKey, {
    context: new TextEncoder().encode(opts.context ?? ROOT_CONTEXT),
    ...(opts.deterministic ? { extraEntropy: false as const } : {}),
  });
  return bytesToHex(sig);
}

export function pqVerify(publicKey: Hex, digest: Hex, signature: Hex, context = ROOT_CONTEXT): boolean {
  return ml_dsa65.verify(hexToBytes(signature), hexToBytes(digest), hexToBytes(publicKey), {
    context: new TextEncoder().encode(context),
  });
}

/** HybridValidator signature: ecdsa(65) ‖ ml-dsa-65(3309), both over the same hash. */
export function hybridSignature(ecdsaSignature: Hex, mldsaSignature: Hex): Hex {
  if (size(ecdsaSignature) !== 65) throw new Error('ECDSA signature must be 65 bytes');
  if (size(mldsaSignature) !== MLDSA65_SIGNATURE_BYTES) throw new Error('ML-DSA-65 signature must be 3309 bytes');
  return concat([ecdsaSignature, mldsaSignature]);
}

/** HybridValidator install data: owner(20) ‖ ML-DSA-65 public key(1952). */
export function hybridInstallData(owner: Hex, publicKey: Hex): Hex {
  if (size(publicKey) !== MLDSA65_PUBLIC_KEY_BYTES) throw new Error('ML-DSA-65 public key must be 1952 bytes');
  return concat([owner, publicKey]);
}
