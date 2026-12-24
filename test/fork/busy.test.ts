import { createPublicClient, http, parseEther } from 'viem';
import type { LocalAccount } from 'viem/accounts';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { NATIVE_COIN, type Prover } from '@moorcash/sdk';
import { fund, moor, rpcUrl } from './chain-copy';
import { realProver } from './prover';

let prover: Prover;

beforeAll(async () => {
  prover = await realProver();
});
afterAll(() => prover?.close());

it('gets through when somebody else pays between its estimate and its arrival', async () => {
  const other = await moor.open({ account: await fund('1'), prover });
  const account = await fund('1');
  const slow = {
    ...account,
    signTransaction: async (...args: Parameters<LocalAccount['signTransaction']>) => {
      await other.deposit({ token: NATIVE_COIN, amount: parseEther('0.01') });
      return account.signTransaction(...args);
    },
  } as LocalAccount;
  const balance = await moor.open({ account: slow, prover });
  const { hash } = await balance.deposit({ token: NATIVE_COIN, amount: parseEther('0.1') });

  const client = createPublicClient({ transport: http(rpcUrl) });
  const [{ gas }, { gasUsed }] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
  ]);
  // One such payment often fits in a limit without room too, so the room itself is checked.
  expect(Number(gas) / Number(gasUsed)).toBeGreaterThan(1.3);
});
