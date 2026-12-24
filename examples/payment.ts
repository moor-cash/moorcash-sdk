// Spends real money: node --env-file=.env examples/payment.ts <moor address> <amount in ETH>
import { MoorError, NATIVE_COIN, createMoor } from '@moorcash/sdk';
import { fileStorage, nodeProver } from '@moorcash/sdk/node';
import { formatEther, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const [to, ether] = process.argv.slice(2);
const { PRIVATE_KEY, RPC_URL } = process.env;
if (!to || !ether || !PRIVATE_KEY) {
  console.error('usage: node --env-file=.env examples/payment.ts <moor address> <amount in ETH>');
  process.exit(1);
}

const moor = createMoor(RPC_URL ? { rpcUrl: RPC_URL } : {});
const prover = await nodeProver({ directory: '.cache/circuit' });
const storage = fileStorage('.cache/scan.db');
const balance = await moor.open({
  account: privateKeyToAccount(PRIVATE_KEY as Hex),
  prover,
  storage,
});
console.log(`private balance: ${formatEther(balance.balanceOf(NATIVE_COIN).amount)} ETH`);

try {
  const payment = await balance.send(
    { token: NATIVE_COIN, amount: parseEther(ether), to },
    { onStep: (step) => console.log(step) },
  );
  console.log(`paid: ${moor.chain.explorerUrl}/tx/${payment.hash}`);
} catch (e) {
  if (!(e instanceof MoorError)) throw e;
  console.error(`${e.code}: ${e.message}`);
  process.exitCode = 1;
} finally {
  balance.close();
  storage.close();
  await prover.close();
}
