import { Hono } from 'hono';
import {
  concat,
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionData,
  encodeFunctionData,
  isAddress,
  isHex,
  keccak256,
  size,
  slice,
  toHex,
  type Address,
  type Hex,
  type Log,
  type RpcLog,
  type RpcTransactionReceipt,
} from 'viem';
import { formatUserOperation, formatUserOperationRequest, type RpcUserOperation } from 'viem/account-abstraction';
import { AEVUM, entryPointAbi, OWNER_OP_GAS, packUserOp, userOpHash, type UserOp } from '@checkweigh/sdk';
import { reasonFromRevert, revertDataOf } from './errors.js';
import { findLatestLog, MAX_RELAY_GAS } from './exec.js';
import { ReceiptTimeoutError, relayerFor, type Relayer } from './relayer.js';

export interface BundlerOptions {
  rpcUrl: string;
  relayerKey: Hex;
  chainId?: number;
  /** how far back eth_getUserOperationReceipt / ByHash look, in blocks (default 5000) */
  lookbackBlocks?: bigint;
}

/** ERC-7769 / JSON-RPC error codes. */
const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  rejected: -32500,
};

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

const ENTRY_POINT: Address = AEVUM.entryPoint;
const userOperationEvent = entryPointAbi.find((x) => x.type === 'event' && x.name === 'UserOperationEvent')!;
const USER_OPERATION_EVENT_TOPIC = keccak256(
  toHex('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)'),
);
const REVERT_REASON_TOPIC = keccak256(toHex('UserOperationRevertReason(bytes32,address,uint256,bytes)'));
const BEFORE_EXECUTION_TOPIC = keccak256(toHex('BeforeExecution()'));

const revertReasonEvent = {
  type: 'event',
  name: 'UserOperationRevertReason',
  inputs: [
    { name: 'userOpHash', type: 'bytes32', indexed: true },
    { name: 'sender', type: 'address', indexed: true },
    { name: 'nonce', type: 'uint256', indexed: false },
    { name: 'revertReason', type: 'bytes', indexed: false },
  ],
} as const;

/** EntryPoint gas for a user operation: what the op itself may burn, the 63/64 rule, and calldata overhead. */
export function handleOpsGas(op: UserOp): bigint {
  const inner =
    op.verificationGasLimit +
    op.callGasLimit +
    (op.paymasterVerificationGasLimit ?? 0n) +
    (op.paymasterPostOpGasLimit ?? 0n);
  const gas = (inner * 65n) / 63n + 500_000n;
  return gas > MAX_RELAY_GAS ? MAX_RELAY_GAS : gas;
}

function parseUserOp(raw: unknown): UserOp {
  if (!raw || typeof raw !== 'object') throw new RpcError(ERR.invalidParams, 'user operation must be an object');
  const r = raw as Record<string, unknown>;
  for (const f of [
    'sender',
    'nonce',
    'callData',
    'callGasLimit',
    'verificationGasLimit',
    'preVerificationGas',
    'maxFeePerGas',
    'maxPriorityFeePerGas',
    'signature',
  ]) {
    if (typeof r[f] !== 'string' || !isHex(r[f])) throw new RpcError(ERR.invalidParams, `${f} must be a hex string`);
  }
  if (!isAddress(r.sender as string)) throw new RpcError(ERR.invalidParams, 'sender must be an address');
  const op = formatUserOperation(raw as RpcUserOperation) as UserOp;
  if (!op.factory || op.factory === '0x') {
    op.factory = undefined;
    op.factoryData = undefined;
  }
  if (!op.paymaster || op.paymaster === '0x') {
    op.paymaster = undefined;
    op.paymasterData = undefined;
    op.paymasterVerificationGasLimit = undefined;
    op.paymasterPostOpGasLimit = undefined;
  }
  return op;
}

/** The v0.7 PackedUserOperation back to its unpacked form. */
function unpack(p: {
  sender: Address;
  nonce: bigint;
  initCode: Hex;
  callData: Hex;
  accountGasLimits: Hex;
  preVerificationGas: bigint;
  gasFees: Hex;
  paymasterAndData: Hex;
  signature: Hex;
}): UserOp {
  const hasFactory = size(p.initCode) >= 20;
  const hasPaymaster = size(p.paymasterAndData) >= 52;
  return {
    sender: p.sender,
    nonce: p.nonce,
    factory: hasFactory ? slice(p.initCode, 0, 20) : undefined,
    factoryData: hasFactory ? (size(p.initCode) > 20 ? slice(p.initCode, 20) : '0x') : undefined,
    callData: p.callData,
    verificationGasLimit: BigInt(slice(p.accountGasLimits, 0, 16)),
    callGasLimit: BigInt(slice(p.accountGasLimits, 16, 32)),
    preVerificationGas: p.preVerificationGas,
    maxPriorityFeePerGas: BigInt(slice(p.gasFees, 0, 16)),
    maxFeePerGas: BigInt(slice(p.gasFees, 16, 32)),
    paymaster: hasPaymaster ? slice(p.paymasterAndData, 0, 20) : undefined,
    paymasterVerificationGasLimit: hasPaymaster ? BigInt(slice(p.paymasterAndData, 20, 36)) : undefined,
    paymasterPostOpGasLimit: hasPaymaster ? BigInt(slice(p.paymasterAndData, 36, 52)) : undefined,
    paymasterData: hasPaymaster ? (size(p.paymasterAndData) > 52 ? slice(p.paymasterAndData, 52) : '0x') : undefined,
    signature: p.signature,
  };
}

/** Human reason for a reverted handleOps simulation (FailedOp is what bundler clients show). */
function failedOpReason(err: unknown): { message: string; data?: Hex } {
  const data = revertDataOf(err);
  if (!data) return { message: 'user operation simulation failed' };
  try {
    const e = decodeErrorResult({ abi: entryPointAbi, data });
    if (e.errorName === 'FailedOp') return { message: e.args[1], data };
    if (e.errorName === 'FailedOpWithRevert') {
      const inner = reasonFromRevert(e.args[2]);
      return {
        message: `${e.args[1]} (${inner === 'invalid_auth_capture_evm_simulation_failed' ? e.args[2] : inner})`,
        data,
      };
    }
  } catch {
    // not an EntryPoint error
  }
  return { message: reasonFromRevert(data), data };
}

const hexQ = (v: bigint | number) => toHex(v);

/**
 * Minimal ERC-4337 v0.7 bundler for Checkweigh owner operations (hybrid ECDSA + ML-DSA-65 signatures, about
 * 9.3M gas of validation, beyond what public bundlers accept). JSON-RPC on POST /. One operation per bundle,
 * simulated with eth_call before the facilitator's relayer submits handleOps and waits for inclusion.
 */
export function createBundler(opts: BundlerOptions): Hono {
  const relayer: Relayer = relayerFor(opts.rpcUrl, opts.relayerKey, opts.chainId);
  const client = relayer.client;
  const lookback = opts.lookbackBlocks ?? 5_000n;
  let chainId: number | undefined = opts.chainId;
  const getChainId = async () => (chainId ??= await client.getChainId());

  const checkEntryPoint = (ep: unknown) => {
    if (typeof ep !== 'string' || ep.toLowerCase() !== ENTRY_POINT.toLowerCase()) {
      throw new RpcError(ERR.invalidParams, `unsupported entry point ${String(ep)}; supported: ${ENTRY_POINT}`);
    }
  };

  const findEvent = async (hash: Hex): Promise<Log | undefined> => {
    const latest = await client.getBlockNumber();
    return findLatestLog(client, {
      address: ENTRY_POINT,
      event: userOperationEvent as never,
      args: { userOpHash: hash },
      fromBlock: latest > lookback ? latest - lookback : 0n,
      toBlock: latest,
    });
  };

  const receiptFor = async (hash: Hex) => {
    const ev = await findEvent(hash);
    if (!ev?.transactionHash) return null;
    const receipt = (await client.request({
      method: 'eth_getTransactionReceipt',
      params: [ev.transactionHash],
    })) as RpcTransactionReceipt | null;
    if (!receipt) return null;
    const decoded = decodeEventLog({
      abi: entryPointAbi,
      eventName: 'UserOperationEvent',
      data: ev.data,
      topics: ev.topics as never,
    });
    const idx = Number(ev.logIndex);
    // logs that belong to this operation: after the previous operation's event (or BeforeExecution), before its own
    let start = -1;
    for (const l of receipt.logs) {
      const li = Number(l.logIndex);
      if (li >= idx) break;
      if (
        l.address.toLowerCase() === ENTRY_POINT.toLowerCase() &&
        (l.topics[0] === USER_OPERATION_EVENT_TOPIC || l.topics[0] === BEFORE_EXECUTION_TOPIC)
      ) {
        start = li;
      }
    }
    const logs = receipt.logs.filter((l) => Number(l.logIndex) > start && Number(l.logIndex) < idx) as RpcLog[];
    const revert = receipt.logs.find(
      (l) =>
        l.address.toLowerCase() === ENTRY_POINT.toLowerCase() &&
        l.topics[0] === REVERT_REASON_TOPIC &&
        l.topics[1] === hash,
    );
    const reason = revert
      ? decodeEventLog({ abi: [revertReasonEvent], data: revert.data, topics: revert.topics as never }).args
          .revertReason
      : undefined;
    return {
      userOpHash: hash,
      entryPoint: ENTRY_POINT,
      sender: decoded.args.sender,
      nonce: hexQ(decoded.args.nonce),
      paymaster: decoded.args.paymaster,
      actualGasCost: hexQ(decoded.args.actualGasCost),
      actualGasUsed: hexQ(decoded.args.actualGasUsed),
      success: decoded.args.success,
      ...(reason ? { reason } : {}),
      logs,
      receipt,
    };
  };

  const methods: Record<string, (params: unknown[]) => Promise<unknown>> = {
    eth_chainId: async () => hexQ(await getChainId()),

    eth_supportedEntryPoints: async () => [ENTRY_POINT],

    eth_estimateUserOperationGas: async ([raw, ep]) => {
      checkEntryPoint(ep);
      const op = parseUserOp(raw);
      return {
        preVerificationGas: hexQ(OWNER_OP_GAS.preVerificationGas),
        verificationGasLimit: hexQ(
          op.factory ? OWNER_OP_GAS.verificationGasLimitWithDeploy : OWNER_OP_GAS.verificationGasLimit,
        ),
        callGasLimit: hexQ(OWNER_OP_GAS.callGasLimit),
        paymasterVerificationGasLimit: '0x0',
        paymasterPostOpGasLimit: '0x0',
      };
    },

    eth_sendUserOperation: async ([raw, ep]) => {
      checkEntryPoint(ep);
      const op = parseUserOp(raw);
      const hash = userOpHash(op, await getChainId());
      const data = encodeFunctionData({
        abi: entryPointAbi,
        functionName: 'handleOps',
        args: [[packUserOp(op)], relayer.address],
      });
      const gas = handleOpsGas(op);
      return relayer.exclusive(async () => {
        // a resend of an operation that already went through is answered with its hash, not a nonce error
        const latest = await client.getBlockNumber();
        const seen = await findLatestLog(client, {
          address: ENTRY_POINT,
          event: userOperationEvent as never,
          args: { userOpHash: hash },
          fromBlock: latest > 999n ? latest - 999n : 0n,
          toBlock: latest,
        });
        if (seen) return hash;
        try {
          await client.call({ account: relayer.address, to: ENTRY_POINT, data, gas });
        } catch (err) {
          const f = failedOpReason(err);
          throw new RpcError(ERR.rejected, f.message, f.data);
        }
        const tx = await relayer.send({ to: ENTRY_POINT, data, gas });
        try {
          const receipt = await relayer.wait(tx);
          if (receipt.status !== 'success') throw new RpcError(ERR.rejected, `handleOps reverted in ${tx}`);
        } catch (err) {
          if (!(err instanceof ReceiptTimeoutError)) throw err;
          // still pending: the hash is valid, eth_getUserOperationReceipt answers once it lands
        }
        return hash;
      });
    },

    eth_getUserOperationReceipt: async ([hash]) => {
      if (typeof hash !== 'string' || !isHex(hash) || size(hash) !== 32)
        throw new RpcError(ERR.invalidParams, 'hash must be bytes32');
      return receiptFor(hash as Hex);
    },

    eth_getUserOperationByHash: async ([hash]) => {
      if (typeof hash !== 'string' || !isHex(hash) || size(hash) !== 32)
        throw new RpcError(ERR.invalidParams, 'hash must be bytes32');
      const ev = await findEvent(hash as Hex);
      if (!ev?.transactionHash) return null;
      const tx = await client.getTransaction({ hash: ev.transactionHash });
      const { functionName, args } = decodeFunctionData({ abi: entryPointAbi, data: tx.input });
      if (functionName !== 'handleOps') return null;
      const id = await getChainId();
      const op = (args[0] as Parameters<typeof unpack>[0][]).map(unpack).find((o) => userOpHash(o, id) === hash);
      if (!op) return null;
      return {
        userOperation: formatUserOperationRequest(op),
        entryPoint: ENTRY_POINT,
        transactionHash: ev.transactionHash,
        blockHash: ev.blockHash,
        blockNumber: hexQ(ev.blockNumber ?? 0n),
      };
    },

    pimlico_getUserOperationGasPrice: async () => {
      const gp = await client.getGasPrice();
      const tier = (num: bigint, den: bigint) => {
        const v = (gp * num) / den;
        return { maxFeePerGas: hexQ(v), maxPriorityFeePerGas: hexQ(v) };
      };
      return { slow: tier(1n, 1n), standard: tier(11n, 10n), fast: tier(5n, 4n) };
    },
  };

  const handle = async (req: unknown) => {
    const r = req as { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown };
    const id = r?.id ?? null;
    if (!r || typeof r !== 'object' || typeof r.method !== 'string') {
      return { jsonrpc: '2.0', id, error: { code: ERR.invalidRequest, message: 'invalid request' } };
    }
    const fn = methods[r.method];
    if (!fn)
      return { jsonrpc: '2.0', id, error: { code: ERR.methodNotFound, message: `method ${r.method} not supported` } };
    try {
      const result = await fn(Array.isArray(r.params) ? r.params : []);
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (err instanceof RpcError) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: err.code, message: err.message, ...(err.data ? { data: err.data } : {}) },
        };
      }
      console.error('[bundler]', err);
      return { jsonrpc: '2.0', id, error: { code: ERR.internal, message: (err as Error).message ?? 'internal error' } };
    }
  };

  const app = new Hono();
  app.post('/', async (c) => {
    const body = await c.req.json().catch(() => undefined);
    if (body === undefined)
      return c.json({ jsonrpc: '2.0', id: null, error: { code: ERR.parse, message: 'parse error' } });
    if (Array.isArray(body)) return c.json(await Promise.all(body.map(handle)));
    return c.json(await handle(body));
  });
  return app;
}

/** Hybrid owner signatures are ECDSA(65) ‖ ML-DSA-65(3309); a stub of that size for gas estimation. */
export const HYBRID_STUB_SIGNATURE: Hex = concat([`0x${'ff'.repeat(65)}`, `0x${'00'.repeat(3309)}`]);
