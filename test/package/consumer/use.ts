import { createMoor, depositFee, keyRootOf, MoorError, type PrivateBalance } from '@moorcash/sdk';
import { fileStorage, nodeProver } from '@moorcash/sdk/node';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

// Never called: it is here for the type check.
export async function pay(directory: string): Promise<PrivateBalance> {
  const account = privateKeyToAccount(generatePrivateKey());
  const moor = createMoor({ rpcUrl: 'https://rpc.example' });
  const usdg = await moor.token('USDG');
  const balance = await moor.open({
    account,
    prover: await nodeProver({ directory }),
    storage: fileStorage('moor.db'),
  });
  const payment = await balance.deposit({ token: usdg.address, amount: 1_000_000n });
  await payment.settled();
  return balance;
}

const root = await keyRootOf(privateKeyToAccount(`0x${'11'.repeat(32)}`));
const silent = createMoor({ rpcUrl: 'http://127.0.0.1:9' });
const failure = await silent.open({ keyRoot: root }).catch((e: unknown) => e);
if (!(failure instanceof MoorError) || failure.code !== 'offline') throw failure;
if (depositFee(1_000_000n) !== 1_500n) throw new Error('the deposit fee is wrong');
// Entry points share one MoorError, so `instanceof` works on errors from all of them.
const storage = fileStorage(':memory:');
storage.close();
