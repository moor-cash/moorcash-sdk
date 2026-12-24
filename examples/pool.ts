// Public data only, no key needed: node examples/pool.ts
import { createMoor } from '@moorcash/sdk';
import { formatUnits, parseUnits } from 'viem';

const moor = createMoor();

const pool = await moor.pool();
console.log(`${pool.notes} notes in the Pool on ${moor.chain.name}`);
for (const { token, amount } of pool.assets) {
  const { symbol, decimals } = await moor.token(token);
  console.log(`  ${formatUnits(amount, decimals)} ${symbol}`);
}

const [usdg, nvda] = await Promise.all([moor.token('USDG'), moor.token('NVDA')]);
const quote = await moor.quote({
  from: usdg.address,
  to: nvda.address,
  amount: parseUnits('100', usdg.decimals),
});
console.log(
  `100 USDG buys ${formatUnits(quote.amountOut, nvda.decimals)} NVDA through ${quote.via}, ` +
    `after Moor's fee of ${formatUnits(quote.fee, usdg.decimals)} USDG`,
);
