// Test helper for forge `vm.ffi`: deterministic ML-DSA-65 (FIPS 204, pure) via @noble/post-quantum.
//   node mldsa.mjs pk   <seedHex32>                      -> 0x<1952-byte public key>
//   node mldsa.mjs sign <seedHex32> <msgHex> <ctxString> -> 0x<3309-byte signature>
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const hexToBytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const toHex = (b) => '0x' + Buffer.from(b).toString('hex');

const [cmd, seedHex, msgHex, ctx] = process.argv.slice(2);
const { publicKey, secretKey } = ml_dsa65.keygen(hexToBytes(seedHex));
if (cmd === 'pk') {
  process.stdout.write(toHex(publicKey));
} else if (cmd === 'sign') {
  const sig = ml_dsa65.sign(hexToBytes(msgHex), secretKey, {
    context: new TextEncoder().encode(ctx ?? ''),
    extraEntropy: false,
  });
  process.stdout.write(toHex(sig));
} else {
  throw new Error('usage: pk <seed> | sign <seed> <msg> <ctx>');
}
