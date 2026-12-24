import { parseEther, parseUnits } from 'viem';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { NATIVE_COIN, createMoor, robinhood, swapFee, type Prover } from '@moorcash/sdk';
import { fund, moor } from './chain-copy';
import { realProver } from './prover';

const USDG = robinhood.tokens[0]!.address;
const usdg = (amount: string) => parseUnits(amount, 6);

// Prices come from the real chain, over the same public RPC as in use: the copy fetches every pool's storage slot by slot.
const live = createMoor();

let prover: Prover;

beforeAll(async () => {
  prover = await realProver();
});
afterAll(async () => {
  await prover?.close();
});

it('trades inside the private balance at the quoted price', async () => {
  const account = await fund('1', [{ token: USDG, amount: usdg('1000') }]);
  const balance = await moor.open({ account, prover });
  await (await balance.deposit({ token: USDG, amount: usdg('1000') })).settled();
  const start = balance.balanceOf(USDG).amount;

  // Into the chain's own coin, then into a listed stock through whatever pools pay best.
  const toCoin = await live.quote({
    from: USDG,
    to: NATIVE_COIN,
    amount: usdg('300'),
    slippage: 0.05,
  });
  expect(toCoin.fee).toBe(swapFee(usdg('300')));
  expect(toCoin.minOut).toBe((toCoin.amountOut * 9_500n) / 10_000n);
  await (await balance.swap(toCoin)).settled();
  expect(balance.balanceOf(USDG).amount).toBe(start - usdg('300'));
  const coins = balance.balanceOf(NATIVE_COIN).amount;
  expect(coins).toBeGreaterThanOrEqual(toCoin.minOut);

  const nvda = await live.token('NVDA');
  const toStock = await live.quote({
    from: USDG,
    to: nvda.address,
    amount: usdg('200'),
    slippage: 0.05,
  });
  const swapped = await balance.swap(toStock);
  await swapped.settled();
  expect(balance.balanceOf(nvda.address).amount).toBeGreaterThanOrEqual(toStock.minOut);
  expect(balance.history()[0]).toMatchObject({
    kind: 'swap',
    from: USDG,
    amount: usdg('200'),
    to: nvda.address,
    amountOut: balance.balanceOf(nvda.address).amount,
    hash: swapped.hash,
  });

  // A price that moved past the quote costs nothing and leaves the balance free to use.
  const before = balance.balanceOf(USDG);
  const stale = { ...toCoin, minOut: toCoin.amountOut * 2n };
  await expect(balance.swap(stale)).rejects.toMatchObject({ code: 'price-moved' });
  expect(balance.balanceOf(USDG)).toEqual(before);
});

it('refuses a quote that cannot be made', async () => {
  const amount = parseEther('1');
  await expect(
    live.quote({ from: NATIVE_COIN, to: robinhood.uniswap.weth, amount }),
  ).rejects.toThrow('two different tokens');
  await expect(live.quote({ from: NATIVE_COIN, to: USDG, amount, slippage: 0.5 })).rejects.toThrow(
    RangeError,
  );
  await expect(
    live.quote({ from: NATIVE_COIN, to: `0x${'ab'.repeat(20)}`, amount }),
  ).rejects.toMatchObject({ code: 'no-route' });
});
