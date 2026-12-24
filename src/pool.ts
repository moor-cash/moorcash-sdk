import { moorPoolAbi, moorReserveAbi } from '@moor/contracts';
import { getAddress, zeroAddress, type Address, type PublicClient } from 'viem';

import { NATIVE_COIN, type MoorChain } from './chains';

export interface PoolState {
  address: Address;
  /** Notes ever made. More of them hide each payment better. */
  notes: number;
  /** What the private balances of everyone add up to, per token. */
  assets: { token: Address; amount: bigint }[];
}

export async function readPool(client: PublicClient, chain: MoorChain): Promise<PoolState> {
  const pool = { address: chain.pool, abi: moorPoolAbi } as const;
  const [notes, tokens, nativeReserve] = await Promise.all([
    client.readContract({ ...pool, functionName: 'nextLeafIndex' }),
    client.readContract({ ...pool, functionName: 'tokens' }),
    client.readContract({ ...pool, functionName: 'nativeReserve' }),
  ]);
  const erc20s = tokens.map((t) => getAddress(t)).filter((t) => t !== NATIVE_COIN);
  const erc20Reserves = await Promise.all(
    erc20s.map(async (token) => ({
      token,
      reserve: await client.readContract({ ...pool, functionName: 'reserveOf', args: [token] }),
    })),
  );
  const assets = await Promise.all(
    [{ token: NATIVE_COIN, reserve: nativeReserve }, ...erc20Reserves]
      .filter(({ reserve }) => reserve !== zeroAddress)
      .map(async ({ token, reserve }) => ({
        token,
        amount: await client.readContract({
          address: reserve,
          abi: moorReserveAbi,
          functionName: 'backed',
        }),
      })),
  );
  return { address: chain.pool, notes: Number(notes), assets };
}
