import { moorPoolAbi, moorReserveAbi } from '@moor/contracts';
import {
  IndexedDbStore,
  MEMO_BYTES,
  MemoryStore,
  ScanIntegrityError,
  Scanner,
  StaleStoreError,
  StoreConflictError,
  StoreError,
  TransactionBuilder,
  decodeAddress,
  depositReserve,
  deriveShieldedKeys,
  encodeAddress,
  evmChain,
  newPaymentAddress,
  readPoolContext,
  rpcEventSource,
  tokenAssetId,
  waitUntilSeen,
  type HeaderSource,
  type NodeLimits,
  type PoolContext,
  type PreparedTransaction,
  type ShieldedKeys,
} from '@moor/shielded';
import {
  erc20Abi,
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';

import { mainAddressOf } from '../interface/apps/web/src/private/mainAddress';
import { NATIVE_COIN, type MoorChain } from './chains';
import { MoorError } from './errors';
import { historyOf, type HistoryEntry } from './history';
import type { Prover } from './prover';
import type { Quote } from './quote';
import { approvalsFor, approveData, asMoorError, transact, type Call, type Payer } from './submit';

export interface TokenAmount {
  token: Address;
  /** In the token's base units. */
  amount: bigint;
}

export interface Balance extends TokenAmount {
  /** The part a payment made now could spend. The rest is in payments that have not settled yet. */
  available: bigint;
}

/**
 * What a payment is busy with. `combining` proves and sends once for each pair of notes it joins first: a proof spends two
 * notes, so a balance made of many small ones needs that before a large payment.
 */
export type PaymentStep = 'proving' | 'combining' | 'approving' | 'sending' | 'confirming';

export interface PaymentOptions {
  onStep?: (step: PaymentStep) => void;
}

export interface Payment {
  /** The transaction, already mined. */
  hash: Hex;
  /**
   * Resolves once the scan has read the payment back and what it returned can be spent again, a few seconds later. Rejects
   * after `timeoutMs` (10 minutes); the payment itself stands either way.
   */
  settled(options?: { timeoutMs?: number }): Promise<void>;
}

/** Where a scan is kept between runs: `fileStorage` in Node, `browserStorage` in a browser. */
export interface ScanStorage {
  /** An IndexedDB factory. Everything written to it is sealed with a key derived from the account's own. */
  readonly indexedDB: object;
}

/** How a scan asks for the Pool's blocks. */
export interface ScanReads {
  blocksPerRequest: bigint;
  headers?: HeaderSource;
  limits?: NodeLimits;
}

export interface PrivateBalanceParts {
  chain: MoorChain;
  client: PublicClient;
  reads: ScanReads;
  keyRoot: Uint8Array;
  payer: Payer | undefined;
  prover: Prover | undefined;
  storage: ScanStorage | undefined;
}

const SETTLE_MS = 600_000;
const POLL_MS = 1_000;
/** Blocks with nothing in them that a scan may leave unsaved: a few hours, read again in one request. */
const UNSAVED_BLOCKS = 100_000n;

/** One account's private balance on one chain. Open it with `moor.open`. */
export class PrivateBalance {
  /** The account's private receiving address, the same one moor.cash shows. */
  readonly address: string;

  // # rather than private, so that printing a balance to a log does not print the keys.
  readonly #parts: PrivateBalanceParts;
  readonly #keys: ShieldedKeys;
  readonly #pool: PoolContext;
  readonly #scanner: Scanner;
  readonly #builder: TransactionBuilder;
  readonly #closeStore: () => void;
  /** Token by the id the Pool gives it. */
  readonly #tokens = new Map<bigint, Address>();
  #lastPayment: Promise<unknown> = Promise.resolve();

  private constructor(
    parts: PrivateBalanceParts,
    keys: ShieldedKeys,
    pool: PoolContext,
    scanner: Scanner,
    builder: TransactionBuilder,
    closeStore: () => void,
  ) {
    this.#parts = parts;
    this.#keys = keys;
    this.#pool = pool;
    this.#scanner = scanner;
    this.#builder = builder;
    this.#closeStore = closeStore;
    this.address = mainAddressOf(keys);
  }

  /** @internal */
  static async open(parts: PrivateBalanceParts): Promise<PrivateBalance> {
    const { chain, client, keyRoot, prover } = parts;
    try {
      const pool = await readPoolContext(client, chain.pool);
      if (pool.chain.chainId !== BigInt(chain.id)) {
        throw new MoorError(
          'wrong-chain',
          `The RPC answers for chain ${pool.chain.chainId}, not for ${chain.name}.`,
        );
      }
      const keys = deriveShieldedKeys(keyRoot, evmChain(chain.id));
      const { store, scanner, close } = await openScan(parts, keys, pool.domain);
      const builder = new TransactionBuilder({
        keys,
        pool,
        scanner,
        prover: prover ?? noProver,
        holds: await store.loadHolds(),
        // Saved so a program that stops in the middle of a payment does not spend the same notes again after a restart.
        onHoldsChange: (holds) => void store.saveHolds(holds).catch(() => undefined),
      });
      const balance = new PrivateBalance(parts, keys, pool, scanner, builder, close);
      await balance.#readTokens();
      return balance;
    } catch (e) {
      throw asMoorError(e, () => false);
    }
  }

  /**
   * A fresh address for the same balance. Nobody can tell that two of them belong together, so give each payer their own. It
   * needs no saving: the scan finds payments to all of them.
   */
  newAddress(): string {
    return encodeAddress(newPaymentAddress(this.#keys));
  }

  /** Reads the Pool up to a few seconds ago. Call it before reading balances or history. */
  async sync(): Promise<void> {
    try {
      await this.#scanner.sync();
      // Asked every time, found something or not, so the RPC cannot tell from the question.
      await this.#readTokens();
    } catch (e) {
      throw asMoorError(e, () => false);
    }
  }

  /** Every token held, as of the last sync. */
  balances(): Balance[] {
    const { holds } = this.#builder;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const byToken = new Map<bigint, Balance>();
    for (const { note, nullifier } of this.#scanner.notes()) {
      if (note.value === 0n) continue;
      const held = byToken.get(note.assetId) ?? {
        token: this.#tokenOf(note.assetId),
        amount: 0n,
        available: 0n,
      };
      held.amount += note.value;
      const deadline = holds.get(nullifier);
      if (deadline === undefined || deadline < now) held.available += note.value;
      byToken.set(note.assetId, held);
    }
    return [...byToken.values()];
  }

  balanceOf(token: Address): Balance {
    const wanted = getAddress(token);
    return (
      this.balances().find((b) => b.token === wanted) ?? {
        token: wanted,
        amount: 0n,
        available: 0n,
      }
    );
  }

  /** Payments in and out, newest first, as of the last sync. */
  history(): HistoryEntry[] {
    return historyOf(this.#scanner, (assetId) => this.#tokenOf(assetId));
  }

  /** Moves money from the public account into the private balance. 0.15% of `amount` is Moor's fee. */
  deposit({ token, amount }: TokenAmount, options?: PaymentOptions): Promise<Payment> {
    const wanted = checkedAmount(token, amount);
    return this.#pay(options, async (payer, step) => {
      await this.#checkDeposit(payer, wanted);
      step('proving');
      return this.#builder.deposit(wanted);
    });
  }

  /**
   * Pays a Moor address. Free of Moor's fee. The chain shows neither the amount, the token nor the recipient, but it does show
   * that the public account made a private payment.
   */
  send(
    { token, amount, to, memo }: TokenAmount & { to: string; memo?: string },
    options?: PaymentOptions,
  ): Promise<Payment> {
    const wanted = checkedAmount(token, amount);
    const note = memo === undefined ? undefined : new TextEncoder().encode(memo);
    if (note && note.length > MEMO_BYTES) {
      throw new RangeError(`a memo is at most ${MEMO_BYTES} bytes of UTF-8 text`);
    }
    const recipient = this.#moorAddress(to);
    return this.#pay(options, async (_payer, step) => {
      await this.#combine(wanted.token, step, () => this.#builder.planSend(wanted));
      step('proving');
      return this.#builder.send({ ...wanted, to: recipient, ...(note && { memo: note }) });
    });
  }

  /** Pays a public account out of the private balance. `to` receives `amount` less Moor's 0.15%. */
  withdraw(
    { token, amount, to }: TokenAmount & { to: Address },
    options?: PaymentOptions,
  ): Promise<Payment> {
    const wanted = { ...checkedAmount(token, amount), recipient: this.#publicAddress(to) };
    return this.#pay(options, async (_payer, step) => {
      await this.#combine(wanted.token, step, () => this.#builder.planWithdraw(wanted));
      step('proving');
      return this.#builder.withdraw(wanted);
    });
  }

  /**
   * Trades inside the private balance, on the terms of a quote from `moor.quote`. The tokens and amounts are public; whose they
   * are is not. Fails with `price-moved` when Uniswap would pay less than `quote.minOut`.
   */
  swap(quote: Quote, options?: PaymentOptions): Promise<Payment> {
    const terms = {
      tokenIn: quote.from,
      tokenOut: quote.to,
      amount: quote.amount,
      minOut: quote.minOut,
      route: quote.route,
    };
    checkedAmount(terms.tokenIn, terms.amount);
    return this.#pay(options, async (_payer, step) => {
      await this.#combine(terms.tokenIn, step, () => this.#builder.planSwap(terms));
      step('proving');
      return this.#builder.swap(terms);
    });
  }

  /** Lets go of the saved scan. The balance cannot be used afterwards. */
  close(): void {
    this.#closeStore();
  }

  /** Runs one payment at a time: two at once would take the same notes and the same nonce. */
  #pay(
    options: PaymentOptions | undefined,
    prepare: (payer: Payer, step: (step: PaymentStep) => void) => Promise<PreparedTransaction>,
  ): Promise<Payment> {
    const { payer, prover } = this.#parts;
    if (!payer) throw new TypeError('open the balance with an account to make payments');
    if (!prover) throw new TypeError('open the balance with a prover to make payments');
    const step = options?.onStep ?? (() => undefined);
    const run = async (): Promise<Payment> => {
      try {
        const tx = await prepare(payer, step);
        const hash = await this.#submit(payer, tx, step);
        return { hash, settled: ({ timeoutMs = SETTLE_MS } = {}) => this.#settled(tx, timeoutMs) };
      } catch (e) {
        throw asMoorError(e, () => this.#isSettling());
      }
    };
    const payment = this.#lastPayment.then(run, run);
    this.#lastPayment = payment.catch(() => undefined);
    return payment;
  }

  async #combine(
    token: Address,
    step: (step: PaymentStep) => void,
    plan: () => { merges: number; needs: bigint },
  ): Promise<void> {
    const payer = this.#parts.payer!;
    for (let left = plan(); left.merges > 0; left = plan()) {
      step('combining');
      const merge = await this.#builder.merge({ token, amount: left.needs });
      await this.#submit(payer, merge, step).catch(beforePaying);
      await waitUntilSeen({ scanner: this.#scanner, pollMs: POLL_MS }, merge);
    }
  }

  async #submit(
    payer: Payer,
    tx: PreparedTransaction,
    step: (step: PaymentStep) => void,
  ): Promise<Hex> {
    const { client } = this.#parts;
    const send = (call: Call) => transact(client, payer, call, () => step('confirming'));
    try {
      if (tx.approval) {
        step('approving');
        const { token, amount } = tx.approval;
        const spender = await depositReserve(client, tx.to, token);
        const wanted = { token, owner: payer.account.address, spender, amount };
        for (const approved of await approvalsFor(client, wanted))
          await send({ to: token, data: approveData(spender, approved), value: 0n }).catch(
            beforePaying,
          );
      }
      step('sending');
      return await send(tx);
    } catch (e) {
      // Refused or never sent, so its notes are free again. With an unknown outcome they stay on hold until the scan sees
      // them spent or the proof runs out.
      if (!(e instanceof MoorError && e.code === 'unconfirmed')) this.#builder.release(tx);
      throw e;
    }
  }

  async #settled(tx: PreparedTransaction, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const spends = new Set(tx.spends.map((n) => n.nullifier));
    const made = new Set<bigint>(tx.commitments);
    let trouble: MoorError | void;
    for (;;) {
      // The payment is mined, so an RPC that stumbles now is no failure of it: ask again.
      trouble = await this.sync().catch((e: unknown) => {
        if (e instanceof MoorError && (e.code === 'offline' || e.code === 'scan')) return e;
        throw e;
      });
      // A deposit spends nothing, so it shows by the note it made.
      const seen =
        spends.size > 0
          ? !this.#scanner.notes().some((n) => spends.has(n.nullifier))
          : this.#scanner.notes({ includeSpent: true }).some((n) => made.has(n.commitment));
      if (seen) return;
      if (Date.now() > deadline) {
        throw new MoorError('settling', 'The scan has not read this payment back yet.', {
          cause: trouble,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  async #checkDeposit(payer: Payer, { token, amount }: TokenAmount): Promise<void> {
    const { client, chain } = this.#parts;
    const { address } = payer.account;
    const native = token === NATIVE_COIN;
    const [held, reserve] = await Promise.all([
      native
        ? client.getBalance({ address })
        : client.readContract({
            address: token,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [address],
          }),
      client.readContract({
        address: chain.pool,
        abi: moorPoolAbi,
        functionName: 'reserveOf',
        args: [token],
      }),
    ]);
    if (held < amount) {
      throw new MoorError('insufficient-tokens', `${address} does not hold that much.`);
    }
    // The Pool makes a missing reserve with the first deposit, and gives it no cap of its own.
    if (reserve === zeroAddress) return;
    const cap = await client.readContract({
      address: reserve,
      abi: moorReserveAbi,
      functionName: 'depositCap',
    });
    if (amount > cap) {
      throw new MoorError('deposit-cap', 'That is more than the Pool takes in one deposit.');
    }
  }

  #moorAddress(to: string): string {
    try {
      decodeAddress(to, this.#pool.chain);
      return to;
    } catch (e) {
      throw asMoorError(e, () => false);
    }
  }

  #publicAddress(to: Address): Address {
    const { chain } = this.#parts;
    // Rejects a mixed-case address whose capitals do not match its checksum: a letter is wrong somewhere.
    if (!isAddress(to)) throw new MoorError('invalid-address', 'That is not a public address.');
    const address = getAddress(to);
    const contracts = [zeroAddress, chain.pool, ...chain.tokens.map((t) => t.address)];
    if (contracts.some((c) => getAddress(c) === address)) {
      throw new MoorError('invalid-address', 'Money sent to that contract would be lost.');
    }
    return address;
  }

  #isSettling(): boolean {
    const { holds } = this.#builder;
    return this.#scanner.notes().some((n) => holds.has(n.nullifier));
  }

  #tokenOf(assetId: bigint): Address {
    const token = this.#tokens.get(assetId);
    // Unreachable after a sync: a note's asset is one the Pool holds.
    if (!token) throw new Error('the balance holds a token the Pool does not list; sync again');
    return token;
  }

  async #readTokens(): Promise<void> {
    const { client, chain } = this.#parts;
    const tokens = await client.readContract({
      address: chain.pool,
      abi: moorPoolAbi,
      functionName: 'tokens',
    });
    for (const token of [NATIVE_COIN, ...tokens]) {
      this.#tokens.set(tokenAssetId(this.#pool.chain, token), getAddress(token));
    }
  }
}

const noProver: Pick<Prover, 'prove'> = {
  prove: () => Promise.reject(new TypeError('this balance was opened without a prover')),
};

function checkedAmount(token: Address, amount: bigint): TokenAmount {
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new RangeError("the amount must be a bigint above zero, in the token's base units");
  }
  if (!isAddress(token))
    throw new MoorError('unknown-token', 'The token must be its contract address.');
  return { token: getAddress(token), amount };
}

function beforePaying(e: unknown): never {
  if (!(e instanceof MoorError && e.code === 'unconfirmed')) throw e;
  throw new MoorError(
    'interrupted',
    'The network did not answer, so the payment was not sent. Wait a minute and try again.',
    { cause: e, ...(e.hash && { hash: e.hash }) },
  );
}

async function openScan(
  { chain, client, reads, storage }: PrivateBalanceParts,
  keys: ShieldedKeys,
  domain: bigint,
) {
  const scan = async (store: MemoryStore | IndexedDbStore) => {
    const scanner = await Scanner.open({
      keys,
      domain,
      source: rpcEventSource(client, chain.pool, undefined, reads.headers, reads.limits),
      store,
      confirmations: chain.confirmations,
      startBlock: chain.poolBlock,
      pageSize: reads.blocksPerRequest,
      saveEvery: UNSAVED_BLOCKS,
    });
    await scanner.sync();
    return scanner;
  };
  if (!storage) {
    const store = new MemoryStore();
    return { store, scanner: await scan(store), close: () => undefined };
  }
  const saved = { keys, pool: chain.pool, indexedDB: storage.indexedDB as IDBFactory };
  const attempt = async () => {
    const store = await IndexedDbStore.open(saved);
    try {
      return { store, scanner: await scan(store), close: () => store.close() };
    } catch (e) {
      store.close();
      throw e;
    }
  };
  try {
    return await attempt();
  } catch (e) {
    // Another program saved first: what it read is good, so go on from there.
    if (e instanceof StoreConflictError) return attempt();
    const outdated = e instanceof StaleStoreError || e instanceof ScanIntegrityError;
    if (!outdated && !(e instanceof StoreError)) throw e;
    // Everything saved can be read from the chain again, so a damaged or outdated scan is dropped, not repaired.
    await IndexedDbStore.delete(saved);
    return attempt();
  }
}
