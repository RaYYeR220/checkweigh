/** Checks that need no chain: revert decoding, request validation that answers before any RPC, bundler plumbing. */
import { encodeErrorResult, parseAbi, zeroAddress, type Address, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  authCaptureEscrowAbi,
  bytes32,
  checkweighOperatorAbi,
  goodsReceiptAbi,
  mandateRegistryAbi,
  OWNER_OP_GAS,
  type Deployment,
} from '@checkweigh/sdk';
import { createBundler, createFacilitator, handleOpsGas, reasonFromRevert, revertDataOf } from '../src/index.js';

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const deployment: Deployment = {
  chainId: 44005,
  startBlock: 1,
  feeReceiver: addr(1),
  mldsa65Verifier: addr(2),
  hybridValidator: addr(3),
  authCaptureEscrow: addr(4),
  erc3009Collector: addr(5),
  mandateRegistry: addr(6),
  goodsReceipt: addr(7),
  checkweighPolicy: addr(8),
  reputationRegistry: addr(9),
  checkweighOperator: addr(10),
  mandatePolicy: addr(11),
};
// never contacted: every request below is answered before the facilitator reads the chain
const RPC = 'http://127.0.0.1:9';
const KEY = `0x${'42'.repeat(32)}` as Hex;

describe('revert decoding', () => {
  const err = (abi: readonly unknown[], errorName: string, args?: readonly unknown[]) =>
    encodeErrorResult({ abi, errorName, args } as never);

  it('names mandate violations with the offending detail', () => {
    expect(reasonFromRevert(err(mandateRegistryAbi, 'LineNotAllowed', [bytes32('beans-decaf-1kg')]))).toBe(
      'checkweigh_line_not_allowed:beans-decaf-1kg',
    );
    expect(reasonFromRevert(err(mandateRegistryAbi, 'QtyExceeded', [bytes32('beans-house-blend-1kg')]))).toBe(
      'checkweigh_qty_exceeded:beans-house-blend-1kg',
    );
    expect(reasonFromRevert(err(mandateRegistryAbi, 'PayeeNotAllowed', [1860n]))).toBe(
      'checkweigh_payee_not_allowed:1860',
    );
    expect(reasonFromRevert(err(mandateRegistryAbi, 'PaymentInfoMismatch', [9]))).toBe(
      'checkweigh_payment_info_mismatch:salt',
    );
    expect(reasonFromRevert(err(mandateRegistryAbi, 'CheckoutAlreadyPaid'))).toBe('checkweigh_checkout_already_paid');
    expect(reasonFromRevert(err(mandateRegistryAbi, 'BadAgentSig'))).toBe('checkweigh_bad_agent_sig');
    expect(reasonFromRevert(err(goodsReceiptAbi, 'ExceedsOrdered', [0n]))).toBe('checkweigh_exceeds_ordered:0');
    expect(reasonFromRevert(err(checkweighOperatorAbi, 'NotReleasable'))).toBe('checkweigh_not_releasable');
  });

  it('uses the x402 binding names where it defines them', () => {
    expect(reasonFromRevert(err(checkweighOperatorAbi, 'AuthorizationDenied'))).toBe(
      'invalid_auth_capture_evm_policy_denied',
    );
    expect(reasonFromRevert(err(checkweighOperatorAbi, 'SaltMismatch'))).toBe(
      'invalid_auth_capture_evm_salt_binding_mismatch',
    );
    expect(reasonFromRevert(err(authCaptureEscrowAbi, 'PaymentAlreadyCollected', [`0x${'ab'.repeat(32)}`]))).toBe(
      'invalid_auth_capture_evm_payment_already_collected',
    );
    expect(reasonFromRevert(err(authCaptureEscrowAbi, 'AfterAuthorizationExpiry', [1, 2]))).toBe(
      'invalid_auth_capture_evm_capture_deadline_expired',
    );
  });

  it('maps FiatToken reason strings and refuses to guess the rest', () => {
    const str = (s: string) =>
      encodeErrorResult({ abi: parseAbi(['error Error(string)']), errorName: 'Error', args: [s] });
    expect(reasonFromRevert(str('FiatTokenV2: invalid signature'))).toBe('invalid_auth_capture_evm_signature');
    expect(reasonFromRevert(str('ERC20: transfer amount exceeds balance'))).toBe(
      'invalid_auth_capture_evm_insufficient_balance',
    );
    expect(reasonFromRevert(str('FiatTokenV2: authorization is expired'))).toBe(
      'invalid_auth_capture_evm_authorization_expired',
    );
    expect(reasonFromRevert(str('something else'))).toBe('invalid_auth_capture_evm_simulation_failed');
    expect(reasonFromRevert('0xdeadbeef')).toBe('invalid_auth_capture_evm_simulation_failed');
    expect(reasonFromRevert(undefined)).toBe('invalid_auth_capture_evm_simulation_failed');
  });

  it('finds revert data inside nested RPC errors', () => {
    expect(revertDataOf({ message: 'x', cause: { cause: { data: '0x1234' } } })).toBe('0x1234');
    expect(revertDataOf({ error: { data: { data: '0xabcd' } } })).toBe('0xabcd');
    expect(revertDataOf(new Error('no data'))).toBeUndefined();
  });
});

describe('facilitator request checks', () => {
  const app = createFacilitator({ rpcUrl: RPC, deployment, relayerKey: KEY });
  const extra = {
    name: 'tUSD8',
    version: '2',
    authCaptureEscrow: deployment.authCaptureEscrow,
    captureAuthorizer: deployment.checkweighOperator,
    operatorType: 'policy',
    receiverAuthorizer: addr(77),
    policy: deployment.checkweighPolicy,
    paymentFlow: 'escrow',
    captureMode: 'deferred',
    captureDeadline: 2_000_000_000,
    refundDeadline: 2_000_600_000,
    minFeeBps: 0,
    maxFeeBps: 50,
    feeRecipient: deployment.feeReceiver,
    assetTransferMethod: 'eip3009',
  };
  const requirements = {
    scheme: 'auth-capture',
    network: 'eip155:44005',
    amount: '2000000',
    asset: addr(99),
    payTo: addr(77),
    maxTimeoutSeconds: 600,
    extra,
  };
  const collect = {
    x402Version: 2,
    accepted: requirements,
    payload: {
      authorization: {
        from: addr(55),
        to: deployment.erc3009Collector,
        value: '2000000',
        validAfter: '0',
        validBefore: '1999999999',
        nonce: `0x${'01'.repeat(32)}`,
      },
      signature: `0x${'02'.repeat(65)}`,
      salt: `0x${'03'.repeat(32)}`,
      saltNonce: `0x${'04'.repeat(32)}`,
    },
    extensions: {
      ap2: {
        vct: 'mandate.payment.1',
        paymentMandate: {
          mandateId: `0x${'05'.repeat(32)}`,
          checkoutHash: `0x${'06'.repeat(32)}`,
          payeeId: '1',
          amount: '2000000',
          issuedAt: 1,
        },
        agentSignature: `0x${'07'.repeat(65)}`,
        checkout: {
          merchantId: '1',
          orderRef: `0x${'08'.repeat(32)}`,
          lines: [],
          total: '2000000',
          deliverBy: 2,
          expiresAt: 3,
        },
        merchantSignature: `0x${'09'.repeat(65)}`,
      },
    },
  };
  const verify = async (paymentPayload: unknown, paymentRequirements: unknown = requirements) =>
    (await (
      await app.request('/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements }),
      })
    ).json()) as { isValid: boolean; invalidReason?: string };
  const withExtra = (patch: Record<string, unknown>) => ({ ...requirements, extra: { ...extra, ...patch } });

  it('advertises the policy operator, the AP2 extension and its signer', async () => {
    const s = (await (await app.request('/supported')).json()) as Record<string, any>;
    expect(s.kinds).toEqual([
      {
        x402Version: 2,
        scheme: 'auth-capture',
        network: 'eip155:44005',
        extra: {
          authCaptureEscrow: deployment.authCaptureEscrow,
          erc3009Collector: deployment.erc3009Collector,
          operators: [
            { address: deployment.checkweighOperator, operatorType: 'policy', policy: deployment.checkweighPolicy },
          ],
        },
      },
    ]);
    expect(s.extensions).toEqual(['ap2']);
    expect(s.signers['eip155:*']).toHaveLength(1);
  });

  it('refuses what it cannot or will not relay, before touching the chain', async () => {
    expect((await app.request('/verify', { method: 'POST', body: 'nope' })).status).toBe(400);
    expect((await verify({ ...collect, payload: { ...collect.payload, salt: '0x01' } })).invalidReason).toBe(
      'invalid_auth_capture_evm_payload_format',
    );
    expect((await verify({ ...collect, extensions: {} })).invalidReason).toBe('checkweigh_missing_ap2_mandate');
    expect((await verify(collect, { ...requirements, scheme: 'exact' })).invalidReason).toBe(
      'invalid_auth_capture_evm_scheme',
    );
    expect((await verify(collect, { ...requirements, network: 'eip155:8453' })).invalidReason).toBe(
      'invalid_auth_capture_evm_network_mismatch',
    );
    expect((await verify(collect, withExtra({ operatorType: 'delegated' }))).invalidReason).toBe(
      'invalid_auth_capture_evm_operator_not_admitted',
    );
    expect((await verify(collect, withExtra({ operatorType: 'escrow-bot' }))).invalidReason).toBe(
      'invalid_auth_capture_evm_unsupported_operator_type',
    );
    expect((await verify(collect, withExtra({ captureAuthorizer: addr(123) }))).invalidReason).toBe(
      'invalid_auth_capture_evm_operator_not_admitted',
    );
    expect((await verify(collect, withExtra({ policy: zeroAddress }))).invalidReason).toBe(
      'invalid_auth_capture_evm_policy',
    );
    expect((await verify(collect, withExtra({ receiverAuthorizer: zeroAddress }))).invalidReason).toBe(
      'invalid_auth_capture_evm_missing_receiver_authorizer',
    );
    expect(
      (await verify(collect, withExtra({ authCaptureEscrow: '0xf96815976523E00e65Be8f34cA5e64b4f41EB19c' })))
        .invalidReason,
    ).toBe('invalid_auth_capture_evm_extra');
    expect((await verify(collect, withExtra({ paymentFlow: 'authorization' }))).invalidReason).toBe(
      'invalid_auth_capture_evm_unsupported_payment_flow',
    );
    expect((await verify(collect, withExtra({ assetTransferMethod: 'permit2' }))).invalidReason).toBe(
      'invalid_auth_capture_evm_unsupported_asset_transfer_method',
    );
  });

  it('relays capture and void but not refund, which has no funding path', async () => {
    const lifecycle = (type: string) => ({
      x402Version: 2,
      accepted: requirements,
      payload: { type, paymentInfo: {}, saltNonce: `0x${'00'.repeat(32)}` },
    });
    expect((await verify(lifecycle('refund'))).invalidReason).toBe(
      'invalid_auth_capture_evm_refund_funding_unavailable',
    );
    expect((await verify(lifecycle('charge'))).invalidReason).toBe('invalid_auth_capture_evm_payload_type');
    expect((await verify(lifecycle('capture'))).invalidReason).toBe('invalid_auth_capture_evm_payload_format');
  });

  it('checks count-in and close-out bodies', async () => {
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect(
      (await post('/checkweigh/receipt', { paymentInfoHash: '0x12', receivedQty: [1], seq: 1, signature: '0x01' }))
        .status,
    ).toBe(400);
    expect(
      (
        await post('/checkweigh/close', {
          paymentInfo: {},
          saltNonce: `0x${'00'.repeat(32)}`,
          action: 'settleOnReceipt',
        })
      ).status,
    ).toBe(400);
    expect((await app.request('/checkweigh/payment/0x1234')).status).toBe(400);
  });
});

describe('bundler plumbing', () => {
  const app = createBundler({ rpcUrl: RPC, relayerKey: KEY, chainId: 44005 });
  const rpc = async (method: string, params: unknown[] = []) =>
    (await (
      await app.request('/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }),
      })
    ).json()) as { id: number; result?: any; error?: { code: number; message: string } };
  const op = {
    sender: addr(0xcafe),
    nonce: '0x0',
    callData: '0x',
    callGasLimit: '0x0',
    verificationGasLimit: '0x0',
    preVerificationGas: '0x0',
    maxFeePerGas: '0x1',
    maxPriorityFeePerGas: '0x1',
    signature: '0x',
  };
  const EP = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';

  it('answers the static methods', async () => {
    expect((await rpc('eth_chainId')).result).toBe('0xabe5');
    expect((await rpc('eth_supportedEntryPoints')).result).toEqual([EP]);
    expect((await rpc('eth_sendRawTransaction')).error?.code).toBe(-32601);
  });

  it('estimates hybrid-signature gas, with room for account deployment', async () => {
    const plain = (await rpc('eth_estimateUserOperationGas', [op, EP])).result;
    expect(BigInt(plain.verificationGasLimit)).toBe(OWNER_OP_GAS.verificationGasLimit);
    expect(BigInt(plain.callGasLimit)).toBe(OWNER_OP_GAS.callGasLimit);
    const deploying = (
      await rpc('eth_estimateUserOperationGas', [{ ...op, factory: addr(0xf), factoryData: '0x12' }, EP])
    ).result;
    expect(BigInt(deploying.verificationGasLimit)).toBe(14_000_000n);
    expect((await rpc('eth_estimateUserOperationGas', [op, addr(1)])).error?.code).toBe(-32602);
    expect((await rpc('eth_estimateUserOperationGas', [{ ...op, nonce: 5 }, EP])).error?.code).toBe(-32602);
  });

  it('sizes handleOps gas from the operation', () => {
    const gas = handleOpsGas({
      sender: addr(1),
      nonce: 0n,
      callData: '0x',
      callGasLimit: 2_000_000n,
      verificationGasLimit: 12_000_000n,
      preVerificationGas: 150_000n,
      maxFeePerGas: 1n,
      maxPriorityFeePerGas: 1n,
      signature: '0x',
    });
    expect(gas).toBeGreaterThan(14_000_000n);
    expect(gas).toBeLessThan(16_000_000n);
  });
});
