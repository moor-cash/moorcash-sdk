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
    `"0xf934901870f8d138e3af2231803fc4a3d7722ddaeddf3a35f26142db1fa55764"`,
  );
});

it('refuses a signer that answers differently every time', async () => {
  const signatures = [`0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`] as const;
  let asked = 0;
  const fickle = {
    ...account,
    signMessage: (message: Parameters<typeof account.signMessage>[0]) =>
      privateKeyToAccount(signatures[asked++]!).signMessage(message),
  } as typeof account;
  await expect(keyRootOf(fickle)).rejects.toThrow('two different signatures');
});

it('refuses a signature of another account', async () => {
  const other = privateKeyToAccount(`0x${'22'.repeat(32)}`);
  const mixed = { ...account, signMessage: other.signMessage } as typeof account;
  await expect(keyRootOf(mixed)).rejects.toThrow('not from the connected account');
});
