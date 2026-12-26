import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { NATIVE_COIN, depositFee } from '@moorcash/sdk';
import { parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { fund, held, moor, rpcUrl } from './chain-copy';
import { CIRCUIT_DIRECTORY, realProver } from './prover';

const root = join(import.meta.dirname, '../..');

let folder: string;

beforeAll(async () => {
  await (await realProver()).close(); // the circuit files, on the first run
  // Inside the package, so that the program finds `@moorcash/sdk` by its name.
  folder = mkdtempSync(join(root, '.cache/readme-'));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it('pays as the README does, one payment after another from a new balance', async () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8').replaceAll('\r', '');
  const sample = [...readme.matchAll(/```ts\n([^]*?)```/g)].find(([, code]) =>
    code!.includes('balance.deposit('),
  )![1]!;

  const privateKey = generatePrivateKey();
  const account = await fund('2', [], privateKey);
  const friend = await moor.open({ account: await fund('0') });
  const shop = privateKeyToAccount(generatePrivateKey()).address;

  const parts: [string, string][] = [
    ['createMoor }', 'createMoor, robinhood }'],
    [
      'createMoor()',
      `createMoor({ chain: { ...robinhood, confirmations: 2n }, rpcUrl: '${rpcUrl}' })`,
    ],
    ["'./moor-circuit'", JSON.stringify(CIRCUIT_DIRECTORY)],
    ["'./moor.db'", JSON.stringify(join(folder, 'moor.db'))],
    ["'moor1…'", `'${friend.address}'`],
    ["'0x…'", `'${shop}'`],
  ];
  const program = parts.reduce((code, [written, real]) => {
    expect(code.split(written)).toHaveLength(2);
    return code.replace(written, () => real);
  }, sample);
  const file = join(folder, 'sample.mts');
  writeFileSync(file, program);
  await promisify(execFile)(process.execPath, [file], {
    env: { ...process.env, PRIVATE_KEY: privateKey },
  });

  await friend.sync();
  expect(friend.history()).toMatchObject([
    { kind: 'received', amount: parseEther('0.2'), memo: 'Invoice 42' },
  ]);
  expect(await moor.client.getBalance({ address: shop })).toBeGreaterThan(parseEther('0.0998'));

  const after = await moor.open({ account });
  const coin = parseEther('1');
  expect(held(after)).toEqual({ [NATIVE_COIN]: coin - depositFee(coin) - parseEther('0.3') });
});
