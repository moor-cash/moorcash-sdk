import { moorPoolAbi, moorReserveAbi, moorSwapAbi } from '@moor/contracts';
import {
  InsufficientFundsError,
  InvalidAddressError,
  ScanIntegrityError,
  StaleStoreError,
  StoreError,
} from '@moor/shielded';
import {
  BaseError,
  ExecutionRevertedError,
  HttpRequestError,
  LimitExceededRpcError,
  RpcRequestError,
  TimeoutError,
  WaitForTransactionReceiptTimeoutError,
  decodeErrorResult,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';

import { MoorError } from './errors';

export interface Call {
  to: Address;
  data: Hex;
  value: bigint;
}

export type Payer = WalletClient<Transport, Chain, Account>;

/** How long to wait for a receipt: less when the node never confirmed that it took the transaction. */
const RECEIPT_MS = { sent: 120_000, unsure: 30_000 };

/**
 * The estimate and half as much again, or what the account can pay for. The Pool's tree and the pools a swap goes through
 * change with every payment of others, so a transaction can need more gas when it lands than when it was estimated, and one
 * that runs out fails. Gas that is not used is not paid for.
 */
async function gasWithRoom(
  client: PublicClient,
  address: Address,
  { gas, maxFeePerGas, value }: { gas: bigint; maxFeePerGas: bigint; value: bigint },
): Promise<bigint> {
  const affordable = ((await client.getBalance({ address })) - value) / maxFeePerGas;
  const wanted = (gas * 3n) / 2n;
  if (affordable >= wanted) return wanted;
  return affordable > gas ? affordable : gas;
}

/**
 * The approvals a deposit needs, in order: the exact amount, as a rule. Some tokens, Tether among them, refuse that while
 * an older approval is left, so that one is cleared first, unless it already covers the deposit.
 */
export async function approvalsFor(
  client: PublicClient,
  {
    token,
    owner,
    spender,
    amount,
  }: { token: Address; owner: Address; spender: Address; amount: bigint },
): Promise<bigint[]> {
  const left = await client
    .readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [owner, spender],
    })
    .catch((e: unknown) => {
      if (isUnanswered(e)) throw e;
      return 0n;
    });
  if (left === 0n) return [amount];
  try {
    await client.call({ account: owner, to: token, data: approveData(spender, amount) });
  } catch (e) {
    if (!finds(e, (x) => x instanceof ExecutionRevertedError)) throw e;
    return left >= amount ? [] : [0n, amount];
  }
  return [amount];
}

export const approveData = (spender: Address, amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] });

/**
 * Signs first and sends second, so the hash is known before anything leaves this machine. A connection that drops while
 * sending then ends in a check of that hash, not in a second payment.
 */
export async function transact(
  client: PublicClient,
  payer: Payer,
  { to, data, value }: Call,
  onSent: () => void,
): Promise<Hex> {
  // Runs the call on the node to price it, so a refusal by the Pool shows here, before anything is sent.
  const request = await payer.prepareTransactionRequest({ to, data, value, type: 'eip1559' });
  const gas = await gasWithRoom(client, payer.account.address, { ...request, value });
  const serializedTransaction = await payer.signTransaction({ ...request, gas } as never);
  const hash = keccak256(serializedTransaction);
  let sent = true;
  try {
    await client.sendRawTransaction({ serializedTransaction });
  } catch (e) {
    if (!isUnanswered(e)) throw e;
    sent = false;
  }
  onSent();
  const receipt = await client
    .waitForTransactionReceipt({ hash, timeout: sent ? RECEIPT_MS.sent : RECEIPT_MS.unsure })
    .catch((cause: unknown) => {
      throw new MoorError(
        'unconfirmed',
        `No answer from the network for ${hash}. It may still arrive, so look it up before you pay again.`,
        { cause, hash },
      );
    });
  if (receipt.status !== 'success') {
    throw new MoorError(
      'refused',
      `The network turned ${hash} down. Only its network fee was spent.`,
      {
        hash,
      },
    );
  }
  return hash;
}

export const finds = (e: unknown, test: (x: unknown) => boolean) =>
  test(e) || (e instanceof BaseError && !!e.walk(test));

/**
 * Whether the RPC gave no answer to go by: no connection, no reply in time, or one that is too busy or limits its requests.
 * Robinhood Chain's public RPC reports its limit as a JSON-RPC error with code 429.
 */
export const isUnanswered = (e: unknown) =>
  finds(
    e,
    (x) =>
      x instanceof HttpRequestError ||
      x instanceof TimeoutError ||
      x instanceof LimitExceededRpcError ||
      x instanceof WaitForTransactionReceiptTimeoutError ||
      (x instanceof RpcRequestError && (x.code === 429 || (x.status ?? 0) >= 429)),
  );

/** The name of the error a Moor contract answered with, or null. */
function refusalOf(e: unknown): string | null {
  if (!(e instanceof BaseError)) return null;
  const holder = e.walk((x) => typeof (x as { data?: unknown }).data === 'string');
  const { data } = (holder ?? {}) as { data?: Hex };
  if (!data) return null;
  try {
    return decodeErrorResult({
      abi: [...moorPoolAbi, ...moorReserveAbi, ...moorSwapAbi],
      data,
    }).errorName;
  } catch {
    return null;
  }
}

const REFUSALS: Record<string, string> = {
  NullifierAlreadySpent:
    'This money was already spent, maybe by another program with the same keys.',
  UnknownRoot: 'The Pool moved on while this was being prepared. Sync and try again.',
};

/** What went wrong, in the SDK's own words. `settling`: part of the balance is still on hold. */
export function asMoorError(e: unknown, settling: () => boolean): MoorError {
  if (e instanceof MoorError) return e;
  if (e instanceof InsufficientFundsError) {
    return settling()
      ? new MoorError('settling', 'Part of the balance is in a payment that has not settled yet.', {
          cause: e,
        })
      : new MoorError('insufficient-balance', 'The private balance does not cover this amount.', {
          cause: e,
        });
  }
  if (e instanceof InvalidAddressError) {
    return new MoorError('invalid-address', 'That is not a Moor address on this chain.', {
      cause: e,
    });
  }
  const refusal = refusalOf(e);
  if (refusal === 'InsufficientOutput') {
    return new MoorError('price-moved', 'The price moved past the quote. Ask for a new one.', {
      cause: e,
    });
  }
  if (refusal === 'DepositAboveCap') {
    return new MoorError('deposit-cap', 'That is more than the Pool takes in one deposit.', {
      cause: e,
    });
  }
  if (refusal) {
    return new MoorError('refused', REFUSALS[refusal] ?? `The Pool refused it (${refusal}).`, {
      cause: e,
    });
  }
  if (isUnanswered(e)) {
    return new MoorError('offline', 'The RPC did not answer, or allows no more requests for now.', {
      cause: e,
    });
  }
  if (finds(e, (x) => /insufficient funds/i.test(String((x as Error | null)?.message)))) {
    return new MoorError('insufficient-gas', 'The public account cannot pay the network fee.', {
      cause: e,
    });
  }
  if (e instanceof BaseError) {
    return new MoorError('refused', 'The network refused it. Nothing was sent.', { cause: e });
  }
  if (e instanceof ScanIntegrityError || e instanceof StaleStoreError || e instanceof StoreError) {
    return new MoorError('scan', 'The Pool could not be read to the end. Sync again.', {
      cause: e,
    });
  }
  return new MoorError('proof', 'The proof could not be made. Nothing was sent.', { cause: e });
}
