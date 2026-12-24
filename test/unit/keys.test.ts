import { keccak256 } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect, it } from 'vitest';

import { keyRootOf } from '../../src/index';

const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);

it('gives one account one root, for good', async () => {
  const root = await keyRootOf(account);
  expect(root).toHaveLength(64);
  // Another value here would open another, empty balance for everyone who already uses the SDK.
  expect(keccak256(root)).toMatchInlineSnapshot(
    `"0xa03e257af679d3e2d4508e01590b14cbea7600565525e73c7c6f15c8ef77d0a1"`,
  );
});

it('refuses a signer that answers differently every time', async () => {
  const signatures = [`0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`] as const;
  let asked = 0;
  const fickle = {
    ...account,
    signTypedData: (message: Parameters<typeof account.signTypedData>[0]) =>
      privateKeyToAccount(signatures[asked++]!).signTypedData(message),
  } as typeof account;
  await expect(keyRootOf(fickle)).rejects.toThrow('two different signatures');
});

it('refuses a signature of another account', async () => {
  const other = privateKeyToAccount(`0x${'22'.repeat(32)}`);
  const mixed = { ...account, signTypedData: other.signTypedData } as typeof account;
  await expect(keyRootOf(mixed)).rejects.toThrow('not from the connected account');
});
