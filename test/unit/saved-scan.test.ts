import * as shielded from '@moor/shielded';
import { HttpRequestError, createPublicClient, custom } from 'viem';
import { beforeEach, expect, it, vi } from 'vitest';

import { createMoor, robinhood, type Quote } from '../../src/index';
import { PrivateBalance } from '../../src/private-balance';

const scan = vi.hoisted(() => ({
  failures: [] as Error[],
  options: {} as shielded.ScannerOptions,
  headers: undefined as shielded.HeaderSource | undefined,
  opened: 0,
  deleted: 0,
}));

vi.mock('@moor/shielded', async (original) => {
  const real = await original<typeof shielded>();
  const store = { loadHolds: () => Promise.resolve([]), close: () => undefined };
  return {
    ...real,
    readPoolContext: () =>
      Promise.resolve({ address: robinhood.pool, chain: real.evmChain(robinhood.id), domain: 1n }),
    IndexedDbStore: {
      open: () => Promise.resolve(store),
      delete: () => Promise.resolve(void scan.deleted++),
    },
    TransactionBuilder: class {
      planSwap = () => ({ merges: 0 });
      swap = () => Promise.resolve({ spends: [], commitments: [5n] });
    },
    rpcEventSource: (_client: unknown, _pool: unknown, _forwarder: unknown, headers: never) => {
      scan.headers = headers;
      return {};
    },
    Scanner: {
      open: (options: shielded.ScannerOptions) => {
        scan.opened++;
        scan.options = options;
        return Promise.resolve({
          notes: () => (scan.failures.length > 0 ? [] : [{ commitment: 5n }]),
          sync: () => {
            const failure = scan.failures.shift();
            return failure ? Promise.reject(failure) : Promise.resolve();
          },
        });
      },
    },
  };
});

vi.mock('../../src/submit', async (original) => ({
  ...(await original<object>()),
  transact: () => Promise.resolve('0x01'),
}));

const client = createPublicClient({
  transport: custom({ request: () => Promise.reject(new Error('no answer')) }),
});
client.readContract = (() => Promise.resolve([])) as never;
const open = (more: object = {}) =>
  PrivateBalance.open({
    chain: robinhood,
    client,
    reads: { blocksPerRequest: 1_000n },
    keyRoot: new Uint8Array(64).fill(7),
    payer: undefined,
    prover: undefined,
    storage: { indexedDB: {} },
    ...more,
  });

beforeEach(() => Object.assign(scan, { failures: [], opened: 0, deleted: 0 }));

it.each([
  new shielded.StoreError('damaged'),
  new shielded.StaleStoreError('from another chain'),
  new shielded.ScanIntegrityError('no longer fits'),
])('drops a saved scan that cannot be used and reads again: $name', async (failure) => {
  scan.failures = [failure];
  await open();
  expect(scan).toMatchObject({ opened: 2, deleted: 1 });
});

it('keeps what another program saved in the meantime', async () => {
  scan.failures = [new shielded.StoreConflictError('saved first')];
  await open();
  expect(scan).toMatchObject({ opened: 2, deleted: 0 });
});

it('says the Pool could not be read, not that a proof failed', async () => {
  const balance = await open();
  scan.failures = [new shielded.ScanIntegrityError('a leaf is missing')];
  await expect(balance.sync()).rejects.toMatchObject({ code: 'scan' });
  await balance.sync();
});

it('keeps looking for a payment that is mined when the RPC stumbles', async () => {
  const balance = await open({ payer: {}, prover: {} });
  const payment = await balance.swap({
    from: robinhood.coin.address,
    to: robinhood.tokens[0]!.address,
    amount: 1n,
  } as Quote);
  scan.failures = [
    new shielded.ScanIntegrityError('a leaf is missing'),
    new HttpRequestError({ url: 'https://rpc.example', status: 503 }),
  ];
  vi.useFakeTimers();
  const settled = payment.settled();
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  await settled;
  expect(scan.failures).toEqual([]);
});

it.each([
  { rpcUrl: robinhood.rpcUrl, blocks: 2_000_000n, elsewhere: true },
  { rpcUrl: 'https://rpc.example', blocks: 100_000n, elsewhere: false },
])('asks $rpcUrl for $blocks blocks at a time', async ({ rpcUrl, blocks, elsewhere }) => {
  const moor = createMoor({ rpcUrl });
  moor.client.readContract = (() => Promise.resolve([])) as never;
  await moor.open({ keyRoot: new Uint8Array(64).fill(7) });
  expect(scan.options).toMatchObject({
    pageSize: blocks,
    saveEvery: 100_000n,
    confirmations: 10n,
  });
  expect(scan.headers !== undefined).toBe(elsewhere);
});

it('keeps the saved scan when the network fails', async () => {
  scan.failures = [new Error('no answer')];
  await expect(open()).rejects.toThrow();
  expect(scan).toMatchObject({ opened: 1, deleted: 0 });
});
