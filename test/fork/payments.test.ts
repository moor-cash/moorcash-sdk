import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex, parseEther, parseUnits } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
  NATIVE_COIN,
  depositFee,
  keyRootOf,
  robinhood,
  withdrawalFee,
  type PaymentStep,
  type Prover,
} from '@moorcash/sdk';
import { fileStorage } from '@moorcash/sdk/node';
import { fund, held, moor } from './chain-copy';
import { realProver } from './prover';

const USDG = robinhood.tokens[0]!.address;
const usdg = (amount: string) => parseUnits(amount, 6);

let prover: Prover;
let folder: string;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'moor-sdk-'));
  prover = await realProver();
});
afterAll(async () => {
  await prover?.close();
  rmSync(folder, { recursive: true, force: true });
});

it('takes money in, pays a Moor address and pays a public account', async () => {
  const account = await fund('10', [{ token: USDG, amount: usdg('500') }]);
  const path = join(folder, 'payer.db');
  const storage = fileStorage(path);
  const balance = await moor.open({ account, prover, storage });
  const friend = await moor.open({ account: await fund('0') });
  expect(balance.balances()).toEqual([]);

  let steps: PaymentStep[] = [];
  const onStep = (step: PaymentStep) => void steps.push(step);

  // Three deposits at once: they go out one after another.
  const one = parseEther('1');
  const deposits = await Promise.all(
    [1, 2, 3].map(() => balance.deposit({ token: NATIVE_COIN, amount: one })),
  );
  const approved = await balance.deposit({ token: USDG, amount: usdg('400') }, { onStep });
  expect(steps).toEqual(['proving', 'approving', 'confirming', 'sending', 'confirming']);
  await Promise.all([...deposits, approved].map((p) => p.settled()));
  const each = one - depositFee(one);
  const dollars = usdg('400') - depositFee(usdg('400'));
  expect(held(balance)).toEqual({ [NATIVE_COIN]: each * 3n, [USDG]: dollars });
  expect(await moor.client.getBalance({ address: account.address })).toBeLessThan(parseEther('7'));

  // Needs all three notes, so two are joined first.
  steps = [];
  const sent = await balance.send(
    { token: NATIVE_COIN, amount: parseEther('2.5'), to: friend.newAddress(), memo: 'Invoice 42' },
    { onStep },
  );
  expect(steps).toEqual(['combining', 'sending', 'confirming', 'proving', 'sending', 'confirming']);
  expect(balance.balanceOf(NATIVE_COIN).available).toBeLessThan(each * 3n - parseEther('2.5'));
  await sent.settled();
  await friend.sync();
  expect(held(friend)).toEqual({ [NATIVE_COIN]: parseEther('2.5') });
  expect(friend.history()).toMatchObject([
    { kind: 'received', amount: parseEther('2.5'), memo: 'Invoice 42', hash: sent.hash },
  ]);

  const shop = privateKeyToAccount(generatePrivateKey()).address;
  const out = await balance.withdraw({ token: USDG, amount: usdg('100'), to: shop });
  await out.settled();
  const received = await moor.client.readContract({
    address: USDG,
    abi: [
      {
        type: 'function',
        name: 'balanceOf',
        stateMutability: 'view',
        inputs: [{ name: 'account', type: 'address' }],
        outputs: [{ name: '', type: 'uint256' }],
      },
    ],
    functionName: 'balanceOf',
    args: [shop],
  });
  expect(received).toBe(usdg('100') - withdrawalFee(usdg('100')));

  const end = { [NATIVE_COIN]: each * 3n - parseEther('2.5'), [USDG]: dollars - usdg('100') };
  expect(held(balance)).toEqual(end);
  expect(balance.history().map((h) => h.kind)).toEqual([
    'withdrawal',
    'sent',
    'deposit',
    'deposit',
    'deposit',
    'deposit',
  ]);
  expect(balance.history()[1]).toMatchObject({ memo: 'Invoice 42', amount: parseEther('2.5') });

  const pool = await moor.pool();
  expect(pool.notes).toBeGreaterThan(0);
  expect(pool.assets.find((a) => a.token === USDG)!.amount).toBeGreaterThanOrEqual(end[USDG]!);

  // The next run opens from the file, and the file gives nothing away.
  balance.close();
  storage.close();
  const saved = readFileSync(path);
  const root = await keyRootOf(account);
  expect(saved.includes(Buffer.from(root))).toBe(false);
  expect(saved.includes('Invoice 42')).toBe(false);
  expect(saved.includes(Buffer.from(bytesToHex(root).slice(2)))).toBe(false);
  const reopened = fileStorage(path);
  const again = await moor.open({ keyRoot: root, storage: reopened });
  expect(held(again)).toEqual(end);
  expect(again.address).toBe(balance.address);
  again.close();
  reopened.close();
});
