import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  hashTypedData,
  pad,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { AEVUM } from './chain.js';

/** Kernel v3.1 (ZeroDev), as deployed on Aevum. */
export const kernelAbi = parseAbi([
  'function initialize(bytes21 rootValidator, address hook, bytes validatorData, bytes hookData, bytes[] initConfig)',
  'function installValidations(bytes21[] vIds, (uint32 nonce, address hook)[] configs, bytes[] validationData, bytes[] hookData)',
  'function uninstallValidation(bytes21 vId, bytes deinitData, bytes hookDeinitData)',
  'function execute(bytes32 mode, bytes executionCalldata)',
  'function currentNonce() view returns (uint32)',
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);

export const kernelFactoryAbi = parseAbi([
  'function createAccount(bytes data, bytes32 salt) payable returns (address)',
  'function getAddress(bytes data, bytes32 salt) view returns (address)',
]);

export const entryPointAbi = parseAbi([
  'function getNonce(address sender, uint192 key) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
  'function depositTo(address account) payable',
  'struct PackedUserOperation { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }',
  'function handleOps(PackedUserOperation[] ops, address beneficiary)',
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
  'error FailedOp(uint256 opIndex, string reason)',
  'error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)',
]);

/** A fresh Kernel v3.1 account starts with currentNonce = 1 (set in initialize). */
export const FRESH_ACCOUNT_VALIDATION_NONCE = 1;

const EXEC_MODE_SINGLE: Hex = pad('0x00', { size: 32 });
const EXEC_MODE_BATCH: Hex = pad('0x01', { size: 32, dir: 'right' });

/** ValidationId for a validator module: 0x01 ‖ address. */
export const validatorId = (validator: Address): Hex => concat(['0x01', validator]);

/** ValidationId for a permission: 0x02 ‖ permissionId(4) ‖ 16 zero bytes. */
export const permissionValidationId = (permissionId: Hex): Hex => concat(['0x02', permissionId, pad('0x', { size: 16 })]);

export const kernelInitData = (rootValidator: Address, validatorData: Hex): Hex =>
  encodeFunctionData({
    abi: kernelAbi,
    functionName: 'initialize',
    args: [validatorId(rootValidator), zeroAddress, validatorData, '0x', []],
  });

export const factoryCalldata = (initData: Hex, salt: Hex): Hex =>
  encodeFunctionData({ abi: kernelFactoryAbi, functionName: 'createAccount', args: [initData, salt] });

export function predictAccount(client: PublicClient, initData: Hex, salt: Hex): Promise<Address> {
  return client.readContract({
    address: AEVUM.kernelFactory,
    abi: kernelFactoryAbi,
    functionName: 'getAddress',
    args: [initData, salt],
  });
}

export interface Execution {
  target: Address;
  value: bigint;
  callData: Hex;
}

export const executeSingle = (e: Execution): Hex =>
  encodeFunctionData({
    abi: kernelAbi,
    functionName: 'execute',
    args: [EXEC_MODE_SINGLE, concat([e.target, pad(`0x${e.value.toString(16)}`, { size: 32 }), e.callData])],
  });

export const executeBatch = (execs: Execution[]): Hex =>
  encodeFunctionData({
    abi: kernelAbi,
    functionName: 'execute',
    args: [
      EXEC_MODE_BATCH,
      encodeAbiParameters(
        [
          {
            type: 'tuple[]',
            components: [
              { name: 'target', type: 'address' },
              { name: 'value', type: 'uint256' },
              { name: 'callData', type: 'bytes' },
            ],
          },
        ],
        [execs],
      ),
    ],
  });

/**
 * installValidations call that gives an agent key a Kernel permission: policies = [policy(policyData)], signer = ECDSASigner(agent).
 * `configNonce` is the account's currentNonce() (1 for an account created in the same user operation).
 */
export function installPermissionCalldata(args: {
  permissionId: Hex;
  policy: Address;
  policyData: Hex;
  agent: Address;
  configNonce: number;
  signer?: Address;
}): Hex {
  const perm = [
    concat(['0x0000', args.policy, args.policyData]),
    concat(['0x0000', args.signer ?? AEVUM.ecdsaSigner, args.agent]),
  ];
  return encodeFunctionData({
    abi: kernelAbi,
    functionName: 'installValidations',
    args: [
      [permissionValidationId(args.permissionId)],
      [{ nonce: args.configNonce, hook: '0x0000000000000000000000000000000000000001' }],
      [encodeAbiParameters([{ type: 'bytes[]' }], [perm])],
      ['0x'],
    ],
  });
}

/** Removing a permission (one policy + one signer). */
export const uninstallPermissionCalldata = (permissionId: Hex): Hex =>
  encodeFunctionData({
    abi: kernelAbi,
    functionName: 'uninstallValidation',
    args: [permissionValidationId(permissionId), encodeAbiParameters([{ type: 'bytes[]' }], [['0x', '0x']]), '0x'],
  });

/** Kernel wraps every ERC-1271 hash in its own EIP-712 domain before validators/signers see it. */
export const kernelWrappedHash = (account: Address, hash: Hex, chainId: number = AEVUM.chainId): Hex =>
  hashTypedData({
    domain: { name: 'Kernel', version: '0.3.1', chainId, verifyingContract: account },
    types: { Kernel: [{ name: 'hash', type: 'bytes32' }] },
    primaryType: 'Kernel',
    message: { hash },
  });

/**
 * ERC-1271 signature from a Kernel v3.1 permission: 0x02 ‖ permissionId ‖ 0xff ‖ ecdsa(wrappedHash).
 * (Kernel v3.1 passes policies only the hash in this path, so no per-policy data is attached.)
 */
export const permissionSignature = (permissionId: Hex, ecdsaSignature: Hex): Hex =>
  concat(['0x02', permissionId, '0xff', ecdsaSignature]);

/** Root-validator ERC-1271 signature: 0x00 ‖ validator signature. */
export const rootSignature = (validatorSignature: Hex): Hex => concat(['0x00', validatorSignature]);

/** EntryPoint nonce key for user operations validated by the root validator. */
export const ROOT_NONCE_KEY = 0n;
