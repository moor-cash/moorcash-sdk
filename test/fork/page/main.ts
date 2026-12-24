import { NATIVE_COIN, createMoor, robinhood } from '@moorcash/sdk';
import { browserProver, browserStorage } from '@moorcash/sdk/browser';
import { parseEther, parseUnits, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const USDG = robinhood.tokens[0]!.address;
const usdg = (amount: string) => parseUnits(amount, 6);

/** Every kind of payment, with proofs made in this page's workers. Then opens the balance again from IndexedDB. */
async function pay(rpcUrl: string, privateKey: Hex, friend: string, shop: Address) {
  const moor = createMoor({ chain: { ...robinhood, confirmations: 2n }, rpcUrl });
  const worker = () => new Worker(new URL('./moor-worker.ts', import.meta.url), { type: 'module' });
  const prover = browserProver({ worker, url: `${location.origin}/proving` });
  const open = { account: privateKeyToAccount(privateKey), prover, storage: browserStorage() };
  const balance = await moor.open(open);

  const deposits = await Promise.all([
    balance.deposit({ token: NATIVE_COIN, amount: parseEther('1') }),
    balance.deposit({ token: USDG, amount: usdg('500') }),
  ]);
  await Promise.all(deposits.map((deposit) => deposit.settled()));

  const payments = await Promise.all([
    balance.send({ token: NATIVE_COIN, amount: parseEther('0.2'), to: friend, memo: 'Invoice 42' }),
    balance.withdraw({ token: USDG, amount: usdg('100'), to: shop }),
  ]);
  await Promise.all(payments.map((payment) => payment.settled()));

  // The price comes from the real chain, as in swap.test.ts.
  const quote = await createMoor().quote({
    from: USDG,
    to: NATIVE_COIN,
    amount: usdg('200'),
    slippage: 0.05,
  });
  await (await balance.swap(quote)).settled();
  balance.close();
  await prover.close();

  const saved = await indexedDB.databases();
  const again = await moor.open(open);
  return {
    address: again.address,
    coins: again.balanceOf(NATIVE_COIN).amount,
    dollars: again.balanceOf(USDG).amount,
    bought: quote.minOut,
    kinds: again.history().map(({ kind }) => kind),
    databases: saved.length,
  };
}

declare global {
  interface Window {
    pay: typeof pay;
  }
}
window.pay = pay;
