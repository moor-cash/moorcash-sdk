import { createMoor, robinhood, type PrivateBalance } from '@moorcash/sdk';
import { createTestClient, http, parseEther, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { inject } from 'vitest';

/** The copy of Robinhood Chain that setup.ts started. */
export const rpcUrl = inject('rpcUrl');
export const chain = { ...robinhood, confirmations: 2n };
export const moor = createMoor({ chain, rpcUrl });

const test = createTestClient({ mode: 'anvil', transport: http(rpcUrl) });

/** A new account with this much play money. */
export async function fund(
  coins: string,
  tokens: { token: Address; amount: bigint }[] = [],
  privateKey: Hex = generatePrivateKey(),
) {
  const account = privateKeyToAccount(privateKey);
  await test.setBalance({ address: account.address, value: parseEther(coins) });
  for (const { token, amount } of tokens) {
    await test.request({
      method: 'anvil_dealERC20' as never,
      params: [account.address, token, `0x${amount.toString(16)}`] as never,
    });
  }
  return account;
}

/** The amounts of a balance by token, for comparing. */
export const held = (balance: PrivateBalance) =>
  Object.fromEntries(balance.balances().map((b) => [b.token, b.amount]));
