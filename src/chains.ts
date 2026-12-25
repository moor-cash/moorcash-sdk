import { zeroAddress, type Address } from 'viem';

// Plain data without imports of its own, so the SDK and moor.cash list the same tokens and quote the same venues.
import { ROBINHOOD_TOKENS } from '../interface/apps/web/src/lib/robinhoodTokens';
import { ROBINHOOD_UNISWAP } from '../interface/apps/web/src/lib/robinhoodVenues';

export interface Token {
  symbol: string;
  name: string;
  /** The zero address stands for the chain's own coin. */
  address: Address;
  decimals: number;
  /**
   * On Moor's list, whose addresses were checked by hand. Anyone can deploy a token with any name, so compare the address
   * before you trade one that is not listed.
   */
  listed: boolean;
}

export interface MoorChain {
  id: number;
  name: string;
  /** The coin that pays network fees. */
  coin: Token;
  /** Default RPC, a public one with a request limit. */
  rpcUrl: string;
  /**
   * A second public RPC, asked only for the times of blocks, many at once: `rpcUrl` leaves them out of its logs and refuses
   * that many questions. Never asked when you bring an RPC of your own.
   */
  blockTimesRpcUrl?: string;
  explorerUrl: string;
  pool: Address;
  /** The block the Pool was deployed in: a scan starts there. */
  poolBlock: bigint;
  /** Blocks the scan stays behind the head, so a reorg cannot undo what it saved. */
  confirmations: bigint;
  /** Blocks per eth_getLogs request to `rpcUrl`. Another RPC is asked for 100,000 at a time. */
  blocksPerRequest: bigint;
  tokens: readonly Token[];
  /** Uniswap's quoters, read for swap prices. */
  uniswap: { weth: Address; quoter: Address; v2Router: Address; v4Quoter: Address };
}

/** The address that stands for the chain's own coin in every amount and token field. */
export const NATIVE_COIN: Address = zeroAddress;

export const robinhood: MoorChain = {
  id: 4663,
  name: 'Robinhood Chain',
  coin: { symbol: 'ETH', name: 'Ether', address: NATIVE_COIN, decimals: 18, listed: true },
  rpcUrl: 'https://rpc.mainnet.chain.robinhood.com',
  blockTimesRpcUrl: 'https://robinhood-rpc.publicnode.com',
  explorerUrl: 'https://robin.etherscan.io',
  pool: '0x00000000333a85a114daE0eC29c4A626caEcd1bd',
  poolBlock: 144_984_531n,
  // About a second. One sequencer orders the blocks here, and its public RPC was never seen to step back.
  confirmations: 10n,
  blocksPerRequest: 2_000_000n,
  tokens: [
    {
      symbol: 'USDG',
      name: 'Global Dollar',
      address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
      decimals: 6,
      listed: true,
    },
    ...ROBINHOOD_TOKENS.map(({ symbol, name, address, decimals }) => ({
      symbol,
      name,
      address,
      decimals,
      listed: true,
    })),
  ],
  uniswap: {
    weth: ROBINHOOD_UNISWAP.weth,
    quoter: ROBINHOOD_UNISWAP.quoter,
    v2Router: ROBINHOOD_UNISWAP.v2Router,
    v4Quoter: ROBINHOOD_UNISWAP.v4Quoter,
  },
};

/** The chains Moor is open on. */
export const chains: readonly MoorChain[] = [robinhood];
