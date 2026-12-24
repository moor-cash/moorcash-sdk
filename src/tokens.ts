import { erc20Abi, getAddress, isAddress, isAddressEqual, type PublicClient } from 'viem';

import { NATIVE_COIN, type MoorChain, type Token } from './chains';
import { MoorError } from './errors';

/**
 * A token by listed symbol or by contract address. Symbols are looked up in Moor's list alone, because anyone can deploy a
 * token called USDG. An address outside the list is read from its contract and comes back with `listed: false`.
 */
export async function findToken(
  client: PublicClient,
  chain: MoorChain,
  symbolOrAddress: string,
): Promise<Token> {
  const wanted = symbolOrAddress.trim();
  const known = [chain.coin, ...chain.tokens];
  if (!isAddress(wanted, { strict: false })) {
    const listed = known.find((t) => t.symbol.toLowerCase() === wanted.toLowerCase());
    if (listed) return listed;
    throw new MoorError(
      'unknown-token',
      `${JSON.stringify(wanted)} is not on Moor's list for ${chain.name}. Use the token's contract address.`,
    );
  }
  if (!isAddress(wanted)) {
    throw new MoorError(
      'invalid-address',
      'The capitals do not match this address. Check it for a typo.',
    );
  }
  const address = getAddress(wanted);
  const listed = known.find((t) => isAddressEqual(t.address, address));
  if (listed) return listed;
  if (address === NATIVE_COIN) return chain.coin;
  const read = <N extends 'symbol' | 'name' | 'decimals'>(functionName: N) =>
    client.readContract({ address, abi: erc20Abi, functionName });
  try {
    const [symbol, name, decimals] = await Promise.all([
      read('symbol'),
      read('name'),
      read('decimals'),
    ]);
    return { symbol, name, address, decimals, listed: false };
  } catch (cause) {
    throw new MoorError('unknown-token', `No token answered at ${address} on ${chain.name}.`, {
      cause,
    });
  }
}
