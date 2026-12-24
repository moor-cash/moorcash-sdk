import type { SwapHop } from '@moor/circuits';
import { getAddress, isAddressEqual, type Address, type PublicClient } from 'viem';

import { minOutFor } from '../interface/apps/web/src/lib/split';
import { bestRoute } from '../interface/apps/web/src/private/route';
import { NATIVE_COIN, type MoorChain } from './chains';
import { MoorError } from './errors';
import { swapFee } from './fees';
import { asMoorError, isUnanswered } from './submit';

export interface QuoteRequest {
  /** The token to sell; NATIVE_COIN for the chain's own coin. */
  from: Address;
  to: Address;
  /** What leaves the private balance, Moor's fee included, in base units of `from`. */
  amount: bigint;
  /** How far the price may move against you before the swap fails, as a fraction. Default 0.005 (0.5%), at most 0.05. */
  slippage?: number;
}

export interface Quote {
  from: Address;
  to: Address;
  amount: bigint;
  /** Moor's 0.20%, in `from`. */
  fee: bigint;
  /** What Uniswap pays right now, in `to`. */
  amountOut: bigint;
  /** The least the swap accepts. Public on chain. Anything above it reaches your private balance as well. */
  minOut: bigint;
  /** The pools the swap goes through, in words. */
  via: string;
  route: { hops: readonly SwapHop[]; via: readonly Address[] };
}

export const DEFAULT_SLIPPAGE = 0.005;
const MAX_SLIPPAGE = 0.05;

/**
 * The best price over Uniswap v2, v3 and v4 on the chain itself, over your RPC. No price service learns what you are about to
 * trade. It compares pools with each other, not with a market price: check a thin token yourself.
 */
export async function getQuote(
  client: PublicClient,
  chain: MoorChain,
  request: QuoteRequest,
): Promise<Quote> {
  const { amount, slippage = DEFAULT_SLIPPAGE } = request;
  if (!(slippage > 0 && slippage <= MAX_SLIPPAGE)) {
    throw new RangeError(`slippage must be above 0 and at most ${MAX_SLIPPAGE}`);
  }
  const from = getAddress(request.from);
  const to = getAddress(request.to);
  const fee = swapFee(amount);
  if (amount <= fee) throw new RangeError('the amount must be more than the swap fee');
  const { weth } = chain.uniswap;
  const onUniswap = (token: Address) => (token === NATIVE_COIN ? weth : token);
  if (isAddressEqual(onUniswap(from), onUniswap(to))) {
    throw new RangeError('a swap needs two different tokens');
  }
  const { asking, isIncomplete } = noticingSilence(client);
  const [tokenIn, tokenOut] = [onUniswap(from), onUniswap(to)];
  const route = await bestRoute(asking, chain.uniswap, tokenIn, tokenOut, amount - fee).catch(
    (e: unknown) => {
      throw asMoorError(e, () => false);
    },
  );
  if (isIncomplete()) {
    throw new MoorError('offline', 'The RPC left some of the pools unanswered. Try again.');
  }
  if (!route) {
    throw new MoorError('no-route', 'No Uniswap pool connects these two tokens for this amount.');
  }
  return {
    from,
    to,
    amount,
    fee,
    amountOut: route.amountOut,
    minOut: minOutFor(route.amountOut, slippage),
    via: route.label,
    route: { hops: route.hops, via: route.via },
  };
}

/**
 * bestRoute takes a pool whose quote failed for one that does not exist. When it failed because the RPC was silent, the best
 * pool may be the one missing, and a program would trade at a worse price without knowing.
 */
function noticingSilence(client: PublicClient) {
  let silent = false;
  const noticing =
    <A extends unknown[], R>(ask: (...args: A) => Promise<R>) =>
    (...args: A) =>
      ask(...args).catch((e: unknown) => {
        silent ||= isUnanswered(e);
        throw e;
      });
  const asking = {
    ...client,
    readContract: noticing(client.readContract),
    simulateContract: noticing(client.simulateContract),
  };
  return { asking, isIncomplete: () => silent };
}
