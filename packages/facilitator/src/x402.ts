import {
  encodeFunctionData,
  isAddress,
  isHex,
  parseEventLogs,
  recoverTypedDataAddress,
  size,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  bindSalt,
  captureTypes,
  checkoutFromJson,
  checkoutHash,
  checkSaltBinding,
  checkweighOperatorAbi,
  mandateRegistryAbi,
  operatorDomain,
  paymentInfoFromPayload,
  paymentInfoHash,
  paymentMandateFromJson,
  paymentMandateHash,
  signatureNonce,
  voidTypes,
  type Checkout,
  type Deployment,
  type PaymentInfo,
  type PaymentMandate,
  type PaymentPayload,
  type PaymentRequirements,
  type SettleResponse,
} from '@checkweigh/sdk';
import { blockAtOrBefore, chainNow, execute, findLatestLog, simulate, type Call } from './exec.js';
import {
  closedOf,
  deriveStatus,
  operatorClosed,
  paymentOfCheckout,
  paymentOfMandate,
  paymentState,
  receiptOf,
} from './reads.js';
import type { Relayer } from './relayer.js';
import {
  isBytes32,
  isLifecyclePayload,
  isSignature,
  paymentInfoFromJson,
  type CapturePayload,
  type FacilitatorRequest,
  type LifecyclePaymentPayload,
  type VerifyResponse,
  type VoidPayload,
} from './wire.js';

export interface Ctx {
  deployment: Deployment;
  chainId: number;
  network: string;
  relayer: Relayer;
  client: PublicClient;
}

/** Clock skew floor the binding asks for around deadlines, in seconds. */
const SKEW = 6;

const eq = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

const R = {
  format: 'invalid_auth_capture_evm_payload_format',
  scheme: 'invalid_auth_capture_evm_scheme',
  network: 'invalid_network',
  networkMismatch: 'invalid_auth_capture_evm_network_mismatch',
  extra: 'invalid_auth_capture_evm_extra',
  flow: 'invalid_auth_capture_evm_unsupported_payment_flow',
  operatorType: 'invalid_auth_capture_evm_unsupported_operator_type',
  notAdmitted: 'invalid_auth_capture_evm_operator_not_admitted',
  policy: 'invalid_auth_capture_evm_policy',
  noAuthorizer: 'invalid_auth_capture_evm_missing_receiver_authorizer',
  method: 'invalid_auth_capture_evm_unsupported_asset_transfer_method',
  methodMismatch: 'invalid_auth_capture_evm_payload_method_mismatch',
  captureExpired: 'invalid_auth_capture_evm_capture_deadline_expired',
  ordering: 'invalid_auth_capture_evm_deadline_ordering',
  authExpired: 'invalid_auth_capture_evm_authorization_expired',
  notYetValid: 'invalid_auth_capture_evm_authorization_not_yet_valid',
  collector: 'invalid_auth_capture_evm_token_collector_mismatch',
  amount: 'invalid_auth_capture_evm_amount_mismatch',
  nonce: 'invalid_auth_capture_evm_nonce_mismatch',
  salt: 'invalid_auth_capture_evm_salt_binding_mismatch',
  payloadType: 'invalid_auth_capture_evm_payload_type',
  refundFunding: 'invalid_auth_capture_evm_refund_funding_unavailable',
  operatorMismatch: 'invalid_auth_capture_evm_operator_mismatch',
  infoMismatch: 'invalid_auth_capture_evm_payment_info_mismatch',
  authorizerSig: 'invalid_auth_capture_evm_authorizer_signature',
  voidSig: 'invalid_auth_capture_evm_void_authorizer_signature',
  voidFull: 'invalid_auth_capture_evm_void_remainder_full_capture',
  checkoutPaid: 'checkweigh_checkout_already_paid',
  insufficient: 'invalid_auth_capture_evm_insufficient_authorization',
  zeroAuth: 'invalid_auth_capture_evm_zero_authorization',
  unexpectedState: 'invalid_auth_capture_evm_unexpected_payment_state',
  feeRange: 'invalid_auth_capture_evm_fee_bps_out_of_range',
  feeReceiver: 'invalid_auth_capture_evm_fee_receiver',
  noAp2: 'checkweigh_missing_ap2_mandate',
  holdNotObserved: 'checkweigh_hold_not_observed',
} as const;

const uintString = (v: unknown) => typeof v === 'string' && /^[0-9]+$/.test(v);
const uint48 = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Scheme, network, extra and operator checks (binding steps 2–6), against this deployment. */
function checkRequirements(
  ctx: Ctx,
  req: PaymentRequirements,
  accepted: PaymentRequirements | undefined,
): string | undefined {
  const d = ctx.deployment;
  if (!req || typeof req !== 'object') return R.format;
  if (req.scheme !== 'auth-capture' || accepted?.scheme !== 'auth-capture') return R.scheme;
  if (typeof req.network !== 'string' || !/^eip155:\d+$/.test(req.network)) return R.network;
  if (accepted.network !== req.network) return R.networkMismatch;
  if (req.network !== ctx.network) return R.network;
  if (!uintString(req.amount) || !isAddress(req.payTo ?? '') || !isAddress(req.asset ?? '')) return R.format;
  if (typeof req.maxTimeoutSeconds !== 'number' || req.maxTimeoutSeconds <= 0) return R.format;
  const x = req.extra as unknown as Record<string, unknown> | undefined;
  if (!x || typeof x !== 'object') return R.extra;
  for (const f of ['captureAuthorizer', 'feeRecipient', 'name', 'version'])
    if (typeof x[f] !== 'string') return R.extra;
  if (!uint48(x.captureDeadline) || !uint48(x.refundDeadline)) return R.extra;
  if (!uint48(x.minFeeBps) || !uint48(x.maxFeeBps)) return R.extra;
  if ((x.minFeeBps as number) > (x.maxFeeBps as number) || (x.maxFeeBps as number) > 10_000) return R.extra;
  // this deployment's escrow is the only one Checkweigh collects into (no canonical escrow lives on Aevum)
  if (!eq(x.authCaptureEscrow, d.authCaptureEscrow)) return R.extra;
  if (x.autoCapture === true) return R.flow;
  if ((x.paymentFlow ?? 'escrow') !== 'escrow') return R.flow;
  const opType = x.operatorType ?? 'delegated';
  if (opType === 'delegated' || opType === 'custom') return R.notAdmitted;
  if (opType !== 'policy') return R.operatorType;
  if (!eq(x.captureAuthorizer, d.checkweighOperator)) return R.notAdmitted;
  if (
    typeof x.receiverAuthorizer !== 'string' ||
    !isAddress(x.receiverAuthorizer) ||
    eq(x.receiverAuthorizer, zeroAddress)
  ) {
    return R.noAuthorizer;
  }
  if (!eq(x.policy, d.checkweighPolicy)) return R.policy;
  const method = x.assetTransferMethod ?? 'eip3009';
  if (method !== 'eip3009') return R.method;
  return undefined;
}

// ── collect (authorize) ─────────────────────────────────────────────────

interface Collect {
  payer: Address;
  pi: PaymentInfo;
  pih: Hex;
  pm: PaymentMandate;
  pmHash: Hex;
  checkout: Checkout;
  coHash: Hex;
  present: Call;
  authorize: Call;
  validBefore: number;
  validAfter: string;
  maxTimeoutSeconds: number;
  captureDeadline: number;
  refundDeadline: number;
}

type Rejected = { reason: string; payer?: Address; pih?: Hex; pmHash?: Hex };

async function prepareCollect(ctx: Ctx, pp: PaymentPayload, req: PaymentRequirements): Promise<Collect | Rejected> {
  const d = ctx.deployment;
  const p = pp.payload as PaymentPayload['payload'] & { permit2Authorization?: unknown };
  if (!p || typeof p !== 'object') return { reason: R.format };
  if (p.permit2Authorization) return { reason: R.methodMismatch };
  const a = p.authorization;
  if (
    !a ||
    !isAddress(a.from ?? '') ||
    !isAddress(a.to ?? '') ||
    !uintString(a.value) ||
    !uintString(a.validAfter) ||
    !uintString(a.validBefore) ||
    !isBytes32(a.nonce) ||
    !isSignature(p.signature) ||
    !isBytes32(p.salt) ||
    !isBytes32(p.saltNonce)
  ) {
    return { reason: R.format };
  }
  const payer = a.from;
  const ap2 = pp.extensions?.ap2;
  if (
    !ap2?.paymentMandate ||
    !ap2.checkout ||
    !isSignature(ap2.agentSignature) ||
    !isSignature(ap2.merchantSignature)
  ) {
    return { reason: R.noAp2, payer };
  }
  let pm: PaymentMandate;
  let checkout: Checkout;
  try {
    pm = paymentMandateFromJson(ap2.paymentMandate);
    checkout = checkoutFromJson(ap2.checkout);
  } catch {
    return { reason: R.format, payer };
  }

  const bad = checkRequirements(ctx, req, pp.accepted);
  if (bad) return { reason: bad, payer };

  const x = req.extra;
  if (!eq(a.to, d.erc3009Collector)) return { reason: R.collector, payer };
  if (a.value !== req.amount) return { reason: R.amount, payer };

  const pi = paymentInfoFromPayload(req, p);
  if (!eq(signatureNonce(pi, d.authCaptureEscrow, ctx.chainId), a.nonce)) return { reason: R.nonce, payer };
  if (!checkSaltBinding(req, p)) return { reason: R.salt, payer };
  // The payer's own signature is not checked here: a Checkweigh account validates the funding signature only
  // for the digest MandateRegistry.present approves, so it is proven by the simulation of present + authorize.

  const pih = paymentInfoHash(pi, d.authCaptureEscrow, ctx.chainId);
  const pmHash = paymentMandateHash(pm);
  return {
    payer,
    pi,
    pih,
    pm,
    pmHash,
    checkout,
    coHash: checkoutHash(checkout),
    validBefore: Number(a.validBefore),
    validAfter: a.validAfter,
    maxTimeoutSeconds: req.maxTimeoutSeconds,
    captureDeadline: x.captureDeadline,
    refundDeadline: x.refundDeadline,
    present: {
      target: d.mandateRegistry,
      callData: encodeFunctionData({
        abi: mandateRegistryAbi,
        functionName: 'present',
        args: [pm, ap2.agentSignature, checkout, ap2.merchantSignature, pi],
      }),
    },
    authorize: {
      target: d.checkweighOperator,
      callData: encodeFunctionData({
        abi: checkweighOperatorAbi,
        functionName: 'authorize',
        args: [pi, pi.maxAmount, d.erc3009Collector, p.signature, x.receiverAuthorizer, x.policy, BigInt(p.saltNonce)],
      }),
    },
  };
}

/**
 * Deadline ordering and the authorization's time window, against chain time. Kept apart from the static checks
 * so that a payment which was already collected is recognised before its signature window is looked at: a late
 * retry gets its hold back, not "expired".
 */
async function checkTiming(ctx: Ctx, c: Collect): Promise<string | undefined> {
  const now = await chainNow(ctx.client);
  if (c.captureDeadline <= now + SKEW) return R.captureExpired;
  if (
    c.refundDeadline < c.captureDeadline ||
    now + c.maxTimeoutSeconds > c.captureDeadline ||
    c.validBefore > c.captureDeadline
  ) {
    return R.ordering;
  }
  if (c.validBefore <= now + SKEW) return R.authExpired;
  if (c.validAfter !== '0') return Number(c.validAfter) > now ? R.notYetValid : R.format;
  return undefined;
}

const isRejected = <T extends object>(r: T | Rejected): r is Rejected => 'reason' in r;

/** The transaction that placed the hold: the operator's `Held` event for this payment. */
async function findHold(ctx: Ctx, pih: Hex, preApprovalExpiry: number): Promise<Hex | undefined> {
  const d = ctx.deployment;
  const from = BigInt(d.startBlock ?? 0);
  // a hold can only be placed before preApprovalExpiry; start the walk there when that is in the past
  const latest = await ctx.client.getBlock({ blockTag: 'latest' });
  const to =
    Number(latest.timestamp) > preApprovalExpiry
      ? await blockAtOrBefore(ctx.client, preApprovalExpiry, from)
      : latest.number;
  const event = checkweighOperatorAbi.find((x) => x.type === 'event' && x.name === 'Held');
  const log = await findLatestLog(ctx.client, {
    address: d.checkweighOperator,
    event: event as never,
    args: { paymentInfoHash: pih },
    fromBlock: from,
    toBlock: to,
  });
  return log?.transactionHash ?? undefined;
}

/** EOA signatures are recovered locally; anything else goes through ERC-1271 / ERC-6492 on chain. */
async function signedBy(
  ctx: Ctx,
  signer: Address,
  td: Parameters<typeof recoverTypedDataAddress>[0],
): Promise<boolean> {
  try {
    if (eq(await recoverTypedDataAddress(td), signer)) return true;
  } catch {
    // not a 65-byte ECDSA signature: try the contract path
  }
  return ctx.client.verifyTypedData({ ...(td as object), address: signer } as never).catch(() => false);
}

const ext = (pih: Hex, pmHash: Hex, status: string) => ({
  checkweigh: { paymentInfoHash: pih, paymentMandateHash: pmHash, status },
});

/** This account already paid the same merchant-signed cart through another closed mandate (a replay). */
async function paidElsewhere(ctx: Ctx, c: Collect): Promise<boolean> {
  const paid = await paymentOfCheckout(ctx.client, ctx.deployment, c.payer, c.coHash);
  return !/^0x0*$/.test(paid) && !eq(paid, c.pih);
}

export async function verify(ctx: Ctx, body: FacilitatorRequest): Promise<VerifyResponse> {
  if (!body || body.x402Version !== 2 || !body.paymentPayload) return { isValid: false, invalidReason: R.format };
  if (isLifecyclePayload(body.paymentPayload))
    return verifyLifecycle(ctx, body.paymentPayload, body.paymentRequirements);
  const c = await prepareCollect(ctx, body.paymentPayload as PaymentPayload, body.paymentRequirements);
  if (isRejected(c)) return { isValid: false, invalidReason: c.reason, payer: c.payer };
  if (await paidElsewhere(ctx, c)) {
    return { isValid: false, invalidReason: R.checkoutPaid, payer: c.payer, extensions: ext(c.pih, c.pmHash, 'refused') };
  }
  const late = await checkTiming(ctx, c);
  if (late) return { isValid: false, invalidReason: late, payer: c.payer, extensions: ext(c.pih, c.pmHash, 'refused') };
  const reason = await simulate(ctx.relayer, [c.present, c.authorize]);
  if (reason)
    return { isValid: false, invalidReason: reason, payer: c.payer, extensions: ext(c.pih, c.pmHash, 'refused') };
  return { isValid: true, payer: c.payer, extensions: ext(c.pih, c.pmHash, 'verified') };
}

export async function settle(ctx: Ctx, body: FacilitatorRequest): Promise<SettleResponse> {
  const fail = (errorReason: string, extra: Partial<SettleResponse> = {}): SettleResponse => ({
    success: false,
    network: ctx.network,
    errorReason,
    ...extra,
  });
  if (!body || body.x402Version !== 2 || !body.paymentPayload) return fail(R.format);
  if (isLifecyclePayload(body.paymentPayload))
    return settleLifecycle(ctx, body.paymentPayload, body.paymentRequirements);

  const c = await prepareCollect(ctx, body.paymentPayload as PaymentPayload, body.paymentRequirements);
  if (isRejected(c)) return fail(c.reason, { payer: c.payer });
  const d = ctx.deployment;
  const ok = async (transaction: Hex | undefined): Promise<SettleResponse> => ({
    success: true,
    network: ctx.network,
    transaction,
    payer: c.payer,
    extensions: ext(c.pih, c.pmHash, await statusOf(ctx, c.pih)),
  });

  // Payment identity is on chain: a payment this closed mandate (or this cart) already funded is answered with
  // the original transaction, so a client retrying after a timeout can never be collected twice.
  const collectedEarlier = async () => {
    const [byMandate, byCheckout, state] = await Promise.all([
      paymentOfMandate(ctx.client, d, c.pmHash),
      paymentOfCheckout(ctx.client, d, c.payer, c.coHash),
      paymentState(ctx.client, d, c.pih),
    ]);
    const ours = eq(byMandate, c.pih) || eq(byCheckout, c.pih);
    return { ours, presented: eq(byMandate, c.pih), collected: ours && state.hasCollectedPayment };
  };

  return ctx.relayer.exclusive(async () => {
    const before = await collectedEarlier();
    if (before.collected) return ok(await findHold(ctx, c.pih, c.pi.preApprovalExpiry));
    if (await paidElsewhere(ctx, c)) return fail(R.checkoutPaid, { payer: c.payer, extensions: ext(c.pih, c.pmHash, 'refused') });
    const late = await checkTiming(ctx, c);
    if (late) return fail(late, { payer: c.payer, extensions: ext(c.pih, c.pmHash, 'refused') });

    const calls = before.presented ? [c.authorize] : [c.present, c.authorize];
    const r = await execute(ctx.relayer, calls);
    if (!r.ok) {
      if (r.transaction) {
        const after = await collectedEarlier();
        if (after.collected) return ok(await findHold(ctx, c.pih, c.pi.preApprovalExpiry));
      }
      return fail(r.reason, {
        payer: c.payer,
        transaction: r.transaction,
        extensions: ext(c.pih, c.pmHash, 'refused'),
      });
    }
    const held = parseEventLogs({ abi: checkweighOperatorAbi, eventName: 'Held', logs: r.receipt.logs }).some(
      (l) => eq(l.address, d.checkweighOperator) && eq(l.args.paymentInfoHash, c.pih),
    );
    if (!held) return fail(R.holdNotObserved, { payer: c.payer, transaction: r.receipt.transactionHash });
    return ok(r.receipt.transactionHash);
  });
}

// ── lifecycle (capture / void) ──────────────────────────────────────────

interface Lifecycle {
  type: 'capture' | 'void';
  payer: Address;
  pi: PaymentInfo;
  pih: Hex;
  calls: Call[];
  amount?: bigint;
}

async function prepareLifecycle(
  ctx: Ctx,
  pp: LifecyclePaymentPayload,
  req: PaymentRequirements,
): Promise<Lifecycle | Rejected> {
  const d = ctx.deployment;
  const p = pp.payload;
  if (p.type === 'refund') return { reason: R.refundFunding };
  if (p.type !== 'capture' && p.type !== 'void') return { reason: R.payloadType };
  const bad = checkRequirements(ctx, req, pp.accepted);
  if (bad) return { reason: bad };

  let pi: PaymentInfo;
  try {
    pi = paymentInfoFromJson(p.paymentInfo);
  } catch {
    return { reason: R.format };
  }
  const payer = pi.payer;
  if (!isBytes32(p.saltNonce) || !isSignature(p.authorizerSignature)) return { reason: R.format, payer };
  if (typeof p.paymentInfo.salt !== 'string' || !isHex(p.paymentInfo.salt) || size(p.paymentInfo.salt) !== 32) {
    return { reason: R.format, payer };
  }
  const x = req.extra;
  if (!eq(pi.operator, x.captureAuthorizer)) return { reason: R.operatorMismatch, payer };
  if (pi.salt !== bindSalt(x.receiverAuthorizer, x.policy, BigInt(p.saltNonce))) return { reason: R.salt, payer };
  if (
    !eq(pi.receiver, req.payTo) ||
    !eq(pi.token, req.asset) ||
    pi.maxAmount !== BigInt(req.amount) ||
    pi.authorizationExpiry !== x.captureDeadline ||
    pi.refundExpiry !== x.refundDeadline ||
    pi.minFeeBps !== x.minFeeBps ||
    pi.maxFeeBps !== x.maxFeeBps ||
    !eq(pi.feeReceiver, x.feeRecipient)
  ) {
    return { reason: R.infoMismatch, payer };
  }

  const pih = paymentInfoHash(pi, d.authCaptureEscrow, ctx.chainId);
  const domain = operatorDomain(d.checkweighOperator, ctx.chainId);
  const saltNonce = BigInt(p.saltNonce);
  const [state, now] = await Promise.all([paymentState(ctx.client, d, pih), chainNow(ctx.client)]);

  if (p.type === 'void') {
    const v = p as VoidPayload;
    const signed = await signedBy(ctx, x.receiverAuthorizer, {
      domain,
      types: voidTypes,
      primaryType: 'Void',
      message: { paymentInfoHash: pih },
      signature: v.authorizerSignature,
    });
    if (!signed) return { reason: R.authorizerSig, payer };
    if (state.capturableAmount === 0n) return { reason: R.zeroAuth, payer };
    return {
      type: 'void',
      payer,
      pi,
      pih,
      calls: [
        {
          target: d.checkweighOperator,
          callData: encodeFunctionData({
            abi: checkweighOperatorAbi,
            functionName: 'void',
            args: [pi, x.receiverAuthorizer, x.policy, saltNonce, v.authorizerSignature],
          }),
        },
      ],
    };
  }

  const cp = p as CapturePayload;
  for (const f of ['amount', 'feeAmount', 'expectedCapturableAmount', 'expectedRefundableAmount'] as const) {
    if (!uintString(cp[f])) return { reason: R.format, payer };
  }
  if (!isAddress(cp.feeReceiver ?? '')) return { reason: R.format, payer };
  const amount = BigInt(cp.amount);
  const feeAmount = BigInt(cp.feeAmount);
  const expected = {
    capturableAmount: BigInt(cp.expectedCapturableAmount),
    refundableAmount: BigInt(cp.expectedRefundableAmount),
  };
  const signed = await signedBy(ctx, x.receiverAuthorizer, {
    domain,
    types: captureTypes,
    primaryType: 'Capture',
    message: {
      paymentInfoHash: pih,
      amount,
      feeAmount,
      feeReceiver: cp.feeReceiver,
      expectedCapturableAmount: expected.capturableAmount,
      expectedRefundableAmount: expected.refundableAmount,
    },
    signature: cp.authorizerSignature,
  });
  if (!signed) return { reason: R.authorizerSig, payer };
  if (cp.voidAuthorizerSignature !== undefined) {
    const voidSigned =
      isSignature(cp.voidAuthorizerSignature) &&
      (await signedBy(ctx, x.receiverAuthorizer, {
        domain,
        types: voidTypes,
        primaryType: 'Void',
        message: { paymentInfoHash: pih },
        signature: cp.voidAuthorizerSignature,
      }));
    if (!voidSigned) return { reason: R.voidSig, payer };
  }
  if (now >= pi.authorizationExpiry) return { reason: R.captureExpired, payer };
  if (amount === 0n || amount > state.capturableAmount) return { reason: R.insufficient, payer };
  if (state.capturableAmount !== expected.capturableAmount || state.refundableAmount !== expected.refundableAmount) {
    return { reason: R.unexpectedState, payer };
  }
  if (feeAmount < (amount * BigInt(pi.minFeeBps)) / 10_000n || feeAmount > (amount * BigInt(pi.maxFeeBps)) / 10_000n) {
    return { reason: R.feeRange, payer };
  }
  if (!eq(pi.feeReceiver, zeroAddress) && !eq(cp.feeReceiver, pi.feeReceiver)) return { reason: R.feeReceiver, payer };
  if (cp.voidAuthorizerSignature !== undefined && amount >= state.capturableAmount)
    return { reason: R.voidFull, payer };

  const calls: Call[] = [
    {
      target: d.checkweighOperator,
      callData: encodeFunctionData({
        abi: checkweighOperatorAbi,
        functionName: 'capture',
        args: [
          pi,
          amount,
          feeAmount,
          cp.feeReceiver,
          x.receiverAuthorizer,
          x.policy,
          saltNonce,
          expected,
          cp.authorizerSignature,
        ],
      }),
    },
  ];
  if (cp.voidAuthorizerSignature !== undefined) {
    calls.push({
      target: d.checkweighOperator,
      callData: encodeFunctionData({
        abi: checkweighOperatorAbi,
        functionName: 'void',
        args: [pi, x.receiverAuthorizer, x.policy, saltNonce, cp.voidAuthorizerSignature],
      }),
    });
  }
  return { type: 'capture', payer, pi, pih, calls, amount };
}

async function chainStatus(ctx: Ctx, pih: Hex) {
  const d = ctx.deployment;
  const [closed, escrow, receipt, isClosed] = await Promise.all([
    closedOf(ctx.client, d, pih),
    paymentState(ctx.client, d, pih),
    receiptOf(ctx.client, d, pih),
    operatorClosed(ctx.client, d, pih),
  ]);
  return {
    paymentMandateHash: closed.paymentMandateHash,
    status: deriveStatus({ presented: closed.exists, escrow, receipt, closed: isClosed }),
  };
}

const statusOf = async (ctx: Ctx, pih: Hex) => (await chainStatus(ctx, pih)).status;

async function lifecycleExt(ctx: Ctx, pih: Hex) {
  const s = await chainStatus(ctx, pih);
  return ext(pih, s.paymentMandateHash, s.status);
}

async function verifyLifecycle(
  ctx: Ctx,
  pp: LifecyclePaymentPayload,
  req: PaymentRequirements,
): Promise<VerifyResponse> {
  const l = await prepareLifecycle(ctx, pp, req);
  if (isRejected(l)) return { isValid: false, invalidReason: l.reason, payer: l.payer };
  const reason = await simulate(ctx.relayer, l.calls);
  if (reason) return { isValid: false, invalidReason: reason, payer: l.payer };
  return { isValid: true, payer: l.payer, extensions: await lifecycleExt(ctx, l.pih) };
}

async function settleLifecycle(
  ctx: Ctx,
  pp: LifecyclePaymentPayload,
  req: PaymentRequirements,
): Promise<SettleResponse> {
  return ctx.relayer.exclusive(async () => {
    // preconditions read inside the send queue, so the expected balances are checked against current state
    const l = await prepareLifecycle(ctx, pp, req);
    if (isRejected(l)) return { success: false, network: ctx.network, errorReason: l.reason, payer: l.payer };
    const r = await execute(ctx.relayer, l.calls);
    if (!r.ok) {
      return {
        success: false,
        network: ctx.network,
        errorReason: r.reason,
        payer: l.payer,
        transaction: r.transaction,
      };
    }
    return {
      success: true,
      network: ctx.network,
      transaction: r.receipt.transactionHash,
      payer: l.payer,
      extensions: await lifecycleExt(ctx, l.pih),
    };
  });
}
