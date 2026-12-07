import {
  createPublicClient,
  createWalletClient,
  http,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { aevum } from '@checkweigh/sdk';

/** Aevum makes a block about every second; a receipt that has not shown up in 90 s is reported as unknown. */
export const RECEIPT_TIMEOUT_MS = 90_000;
export const RECEIPT_POLL_MS = 1_000;

export const chainFor = (rpcUrl: string, chainId: number = aevum.id): Chain => ({
  ...aevum,
  id: chainId,
  rpcUrls: { default: { http: [rpcUrl] } },
});

export const publicClientFor = (rpcUrl: string, chainId?: number): PublicClient =>
  createPublicClient({ chain: chainFor(rpcUrl, chainId), transport: http(rpcUrl) }) as PublicClient;

/** The transaction went out but no receipt arrived in time: the outcome is unknown, not failed. */
export class ReceiptTimeoutError extends Error {
  constructor(readonly hash: Hex) {
    super(`no receipt for ${hash} within ${RECEIPT_TIMEOUT_MS / 1000} s`);
  }
}

/** One queue per signing address in this process, shared by every app that relays with that key. */
const queues = new Map<string, Promise<unknown>>();

const NONCE_ERROR =
  /nonce too low|nonce too high|invalid nonce|already known|replacement transaction underpriced|nonce has already been used/i;

const messageChain = (err: unknown): string => {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; cur && i < 8; i++) {
    const o = cur as { message?: unknown; details?: unknown; shortMessage?: unknown; cause?: unknown };
    for (const m of [o.shortMessage, o.message, o.details]) if (typeof m === 'string') parts.push(m);
    cur = o.cause;
  }
  return parts.join(' | ');
};

export const isNonceError = (err: unknown) => NONCE_ERROR.test(messageChain(err));

/**
 * The facilitator's single submitting key. Sends are serialised through an in-process queue; each one takes
 * the `pending` nonce from the node (no nonce is cached, so the relayer survives restarts and chain resets),
 * retries once if the node rejects the nonce, and waits for the receipt by polling once a second.
 */
export class Relayer {
  readonly account: PrivateKeyAccount;
  readonly address: Address;
  readonly client: PublicClient;
  readonly chain: Chain;
  private readonly wallet: WalletClient;

  constructor(rpcUrl: string, key: Hex, chainId?: number) {
    this.account = privateKeyToAccount(key);
    this.address = this.account.address;
    this.chain = chainFor(rpcUrl, chainId);
    this.client = createPublicClient({ chain: this.chain, transport: http(rpcUrl) }) as PublicClient;
    this.wallet = createWalletClient({ account: this.account, chain: this.chain, transport: http(rpcUrl) });
  }

  /** Runs `fn` while holding this key's send queue. Whatever `fn` checks on chain cannot race another send. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const key = this.address.toLowerCase();
    const prev = queues.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    queues.set(
      key,
      run.catch(() => undefined),
    );
    return run;
  }

  /** Signs and broadcasts. Call inside `exclusive`. */
  async send(tx: { to: Address; data: Hex; gas: bigint }): Promise<Hex> {
    for (let attempt = 0; ; attempt++) {
      const nonce = await this.client.getTransactionCount({ address: this.address, blockTag: 'pending' });
      try {
        return await this.wallet.sendTransaction({
          account: this.account,
          chain: this.chain,
          to: tx.to,
          data: tx.data,
          gas: tx.gas,
          nonce,
        });
      } catch (err) {
        if (attempt === 0 && isNonceError(err)) continue;
        throw err;
      }
    }
  }

  async wait(hash: Hex): Promise<TransactionReceipt> {
    try {
      return await this.client.waitForTransactionReceipt({
        hash,
        pollingInterval: RECEIPT_POLL_MS,
        timeout: RECEIPT_TIMEOUT_MS,
      });
    } catch (err) {
      if (err instanceof WaitForTransactionReceiptTimeoutError) throw new ReceiptTimeoutError(hash);
      throw err;
    }
  }

  async sendAndWait(tx: { to: Address; data: Hex; gas: bigint }): Promise<TransactionReceipt> {
    return this.wait(await this.send(tx));
  }
}

const relayers = new Map<string, Relayer>();

/** One Relayer per (RPC, key) in this process. */
export function relayerFor(rpcUrl: string, key: Hex, chainId?: number): Relayer {
  const id = `${rpcUrl}|${privateKeyToAccount(key).address.toLowerCase()}|${chainId ?? ''}`;
  let r = relayers.get(id);
  if (!r) {
    r = new Relayer(rpcUrl, key, chainId);
    relayers.set(id, r);
  }
  return r;
}
