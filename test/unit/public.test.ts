import { createPublicClient, custom, encodeAbiParameters, toFunctionSelector } from 'viem';
import { describe, expect, it } from 'vitest';

import { depositFee, robinhood, swapFee, withdrawalFee } from '../../src/index';
import { findToken } from '../../src/tokens';

const NOTHING_THERE = createPublicClient({
  transport: custom({
    request: ({ method }: { method: string }) => {
      throw new Error(`asked the network for ${method}`);
    },
  }),
});

describe('fees', () => {
  it('are 0.15% in, 0.15% out and 0.20% on a swap, to the nearest unit', () => {
    expect(depositFee(1_000_000n)).toBe(1_500n);
    expect(withdrawalFee(1_000_000n)).toBe(1_500n);
    expect(swapFee(1_000_000n)).toBe(2_000n);
    expect([depositFee(333n), depositFee(334n)]).toEqual([0n, 1n]);
  });
});

describe('findToken', () => {
  const find = (wanted: string) => findToken(NOTHING_THERE, robinhood, wanted);
  const USDG = robinhood.tokens[0]!;

  it('knows the listed tokens without asking the network', async () => {
    expect(await find('usdg')).toBe(USDG);
    expect(await find(` ${USDG.address.toLowerCase()} `)).toBe(USDG);
    expect(await find('ETH')).toBe(robinhood.coin);
  });

  it('never looks a symbol up on chain, where anyone can take it', async () => {
    await expect(find('USDGG')).rejects.toMatchObject({ code: 'unknown-token' });
  });

  it('refuses an address whose capitals do not add up', async () => {
    const typo = USDG.address.replace('5fc5', '5Fc5');
    await expect(find(typo)).rejects.toMatchObject({ code: 'invalid-address' });
  });

  it('marks a token read from its contract as not listed', async () => {
    const answers: Record<string, `0x${string}`> = {
      [toFunctionSelector('symbol()')]: encodeAbiParameters([{ type: 'string' }], ['USDG']),
      [toFunctionSelector('name()')]: encodeAbiParameters([{ type: 'string' }], ['Fake Dollar']),
      [toFunctionSelector('decimals()')]: encodeAbiParameters([{ type: 'uint8' }], [6]),
    };
    const client = createPublicClient({
      transport: custom({
        request: ({ params }: { params: [{ data: string }] }) =>
          Promise.resolve(answers[params[0].data]),
      }),
    });
    const address = '0x000000000000000000000000000000000000dEaD';
    expect(await findToken(client, robinhood, address)).toEqual({
      symbol: 'USDG',
      name: 'Fake Dollar',
      address,
      decimals: 6,
      listed: false,
    });
  });
});

it('lists every token once', () => {
  for (const key of ['symbol', 'address'] as const) {
    const all = robinhood.tokens.map((t) => t[key].toLowerCase());
    expect(new Set(all).size).toBe(all.length);
  }
});
