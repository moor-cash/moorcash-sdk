import { NATIVE_COIN, createMoor, robinhood } from '@moorcash/sdk';
import { browserProver, browserStorage } from '@moorcash/sdk/browser';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** Deposits one coin with a proof made in this page's worker, then opens the balance again from IndexedDB. */
async function deposit(rpcUrl: string, privateKey: Hex) {
  const moor = createMoor({ chain: { ...robinhood, confirmations: 2n }, rpcUrl });
  const worker = () => new Worker(new URL('./moor-worker.ts', import.meta.url), { type: 'module' });
  const prover = browserProver({ worker, url: `${location.origin}/proving` });
  const open = { account: privateKeyToAccount(privateKey), prover, storage: browserStorage() };
  const balance = await moor.open(open);
  const payment = await balance.deposit({ token: NATIVE_COIN, amount: 10n ** 18n });
  await payment.settled();
  balance.close();
  await prover.close();
  const again = await moor.open(open);
  return { address: again.address, amount: String(again.balanceOf(NATIVE_COIN).amount) };
}

declare global {
  interface Window {
    deposit: typeof deposit;
  }
}
window.deposit = deposit;
