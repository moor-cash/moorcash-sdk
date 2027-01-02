import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type LocalAccount,
  type PublicClient,
} from 'viem';

import { robinhood, type MoorChain, type Token } from './chains';
import { keyRootOf } from './keys';
import { patient } from './patience';
import { readPool, type PoolState } from './pool';
import { PrivateBalance, type ScanReads, type ScanStorage } from './private-balance';
import type { Prover } from './prover';
import { getQuote, type Quote, type QuoteRequest } from './quote';
import { findToken } from './tokens';

export interface MoorOptions {
  /** Default: Robinhood Chain, the one Moor is open on. */
  chain?: MoorChain;
  /**
   * Your own RPC. It sees your IP address and what you ask for, and it is trusted for prices and for the address a token
   * deposit approves, so use one you trust.
   */
  rpcUrl?: string;
}

export interface OpenOptions {
  /** The public account. It sends the transactions, pays the network fees and shows on chain as the sender. */
  account?: LocalAccount;
  /** From `keyRootOf`. Needed only when the private balance belongs to another account than `account`. */
  keyRoot?: Uint8Array;
  /** Makes the proofs a payment needs: `nodeProver` or `browserProver`. */
  prover?: Prover;
  /** Keeps the scan between runs. Without it the whole Pool is read again every time. */
  storage?: ScanStorage;
}

export interface Moor {
  chain: MoorChain;
  /** The viem client everything below reads through. */
  client: PublicClient;
  /** A token by listed symbol ("USDG") or contract address. */
  token(symbolOrAddress: string): Promise<Token>;
  pool(): Promise<PoolState>;
  quote(request: QuoteRequest): Promise<Quote>;
  /** Opens a private balance and reads the Pool for it. */
  open(options: OpenOptions): Promise<PrivateBalance>;
}

/** Blocks per eth_getLogs request to an RPC whose limit is not known. One that allows less gets the range in halves. */
const CAUTIOUS_RANGE = 100_000n;

export function createMoor({ chain = robinhood, rpcUrl = chain.rpcUrl }: MoorOptions = {}): Moor {
  const network = defineChain({
    id: chain.id,
    name: chain.name,
    nativeCurrency: chain.coin,
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const client: PublicClient = createPublicClient({
    chain: network,
    transport: patient(http(rpcUrl)),
    pollingInterval: 1_000,
  });
  // A quote asks about twenty pools at once, so it goes out in a few batched requests.
  const quoteClient: PublicClient = createPublicClient({
    chain: network,
    transport: http(rpcUrl, { batch: { batchSize: 8 }, timeout: 30_000 }),
  });
  const reads: ScanReads =
    rpcUrl === chain.rpcUrl
      ? {
          blocksPerRequest: chain.blocksPerRequest,
          limits: { logsAtOnce: 1, reservesLater: true },
          ...(chain.blockTimesRpcUrl && { headers: headersFrom(chain.blockTimesRpcUrl) }),
        }
      : { blocksPerRequest: CAUTIOUS_RANGE };
  return {
    chain,
    client,
    token: (symbolOrAddress) => findToken(client, chain, symbolOrAddress),
    pool: () => readPool(client, chain),
    quote: (request) => getQuote(quoteClient, chain, request),
    async open({ account, keyRoot, prover, storage }) {
      if (!account && !keyRoot) throw new TypeError('open needs an account or a key root');
      return PrivateBalance.open({
        chain,
        client,
        reads,
        keyRoot: keyRoot ?? (await keyRootOf(account!)),
        payer:
          account &&
          createWalletClient({ account, chain: network, transport: patient(http(rpcUrl)) }),
        prover,
        storage,
      });
    },
  };
}

/** Block headers from `url`, 50 in a request. When it does not answer, the scan asks the main RPC instead. */
const headersFrom = (url: string): NonNullable<ScanReads['headers']> => ({
  client: createPublicClient({
    transport: http(url, { batch: { batchSize: 50 }, timeout: 5_000 }),
  }),
  atOnce: 100,
});
