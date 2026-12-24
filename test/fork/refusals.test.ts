import { inspect } from 'node:util';

import { parseEther, zeroAddress } from 'viem';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  MoorError,
  NATIVE_COIN,
  createMoor,
  keyRootOf,
  robinhood,
  type Prover,
} from '@moorcash/sdk';
import { chain, fund, moor, rpcUrl } from './chain-copy';
import { realProver } from './prover';

const USDG = robinhood.tokens[0]!.address;

let prover: Prover;

beforeAll(async () => {
  prover = await realProver();
});
afterAll(async () => {
  await prover?.close();
});

describe('refuses, before anything is sent,', () => {
  const nonce = async (address: `0x${string}`) => moor.client.getTransactionCount({ address });

  it('what the account or the balance cannot pay', async () => {
    const account = await fund('1');
    const balance = await moor.open({ account, prover });
    const to = balance.newAddress();
    await expect(
      balance.deposit({ token: NATIVE_COIN, amount: parseEther('2') }),
    ).rejects.toMatchObject({ code: 'insufficient-tokens' });
    await expect(balance.deposit({ token: USDG, amount: 1n })).rejects.toMatchObject({
      code: 'insufficient-tokens',
    });
    // All of it leaves nothing for the network fee.
    await expect(
      balance.deposit({ token: NATIVE_COIN, amount: parseEther('1') }),
    ).rejects.toMatchObject({ code: 'insufficient-gas' });
    await expect(balance.send({ token: USDG, amount: 1n, to })).rejects.toMatchObject({
      code: 'insufficient-balance',
    });
    expect(await nonce(account.address)).toBe(0);
  });

  it('wrong addresses, amounts and memos', async () => {
    const account = await fund('1');
    const balance = await moor.open({ account, prover });
    const to = balance.newAddress();
    const token = NATIVE_COIN;
    const typo = to.slice(0, -1) + (to.endsWith('q') ? 'p' : 'q');
    expect(() => balance.send({ token, amount: 1n, to: typo })).toThrow(MoorError);
    expect(() => balance.send({ token, amount: 1n, to: account.address })).toThrow(MoorError);
    for (const lost of [zeroAddress, robinhood.pool, USDG]) {
      expect(() => balance.withdraw({ token, amount: 1n, to: lost })).toThrow(MoorError);
    }
    expect(() => balance.send({ token, amount: 0n, to })).toThrow(RangeError);
    expect(() => balance.send({ token, amount: 1 as never, to })).toThrow(RangeError);
    expect(() => balance.send({ token, amount: 1n, to, memo: 'é'.repeat(33) })).toThrow(RangeError);
  });

  it('a balance opened without an account or a prover', async () => {
    const account = await fund('1');
    const watching = await moor.open({ keyRoot: await keyRootOf(account) });
    const unproven = await moor.open({ account });
    const deposit = { token: NATIVE_COIN, amount: 1n };
    expect(() => watching.deposit(deposit)).toThrow('with an account');
    expect(() => unproven.deposit(deposit)).toThrow('with a prover');
  });
});

it('shows no keys when a balance is printed', async () => {
  const account = await fund('0');
  const balance = await moor.open({ account });
  expect(inspect(balance, { depth: 9, showHidden: true, breakLength: Infinity })).toBe(
    `PrivateBalance { address: '${balance.address}' }`,
  );
});

it('tells a wrong chain and a silent RPC apart', async () => {
  const account = await fund('0');
  const ethereum = { ...chain, id: 1, name: 'Ethereum' };
  await expect(createMoor({ chain: ethereum, rpcUrl }).open({ account })).rejects.toMatchObject({
    code: 'wrong-chain',
  });
  await expect(
    createMoor({ rpcUrl: 'http://127.0.0.1:9' }).open({ account }),
  ).rejects.toMatchObject({
    code: 'offline',
  });
});
