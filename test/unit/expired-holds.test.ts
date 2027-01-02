import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { noteCommitment, nullifier as noteNullifier } from '@moor/circuits';
import {
  IndexedDbStore,
  deriveShieldedKeys,
  evmChain,
  newPaymentAddress,
  tokenAssetId,
  type OwnedNote,
} from '@moor/shielded';
import { zeroAddress, type Address } from 'viem';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { fieldBytes } from '../../interface/packages/shielded/src/field-bytes';
import { createMoor, robinhood } from '../../src/index';
import { fileStorage } from '../../src/node';

const now = 2_000_000_000n;
const root = new Uint8Array(64).fill(7);
const chain = {
  ...robinhood,
  pool: '0x00000000000000000000000000000000000000AA' as Address,
  poolBlock: 0n,
  confirmations: 0n,
};
const keys = deriveShieldedKeys(root, evmChain(chain.id));
const recipient = newPaymentAddress(keys, new Uint8Array(11).fill(5));
const plainNote = {
  value: 1000n,
  assetId: tokenAssetId(keys.chain, zeroAddress),
  owner: recipient.ownerD,
  rho: 2n,
  rseed: new Uint8Array(32).fill(3),
  label: 4n,
};
const note: OwnedNote = {
  note: plainNote,
  diversifier: recipient.diversifier,
  position: 0,
  commitment: noteCommitment(1n, plainNote),
  nullifier: noteNullifier(1n, keys.nk, plainNote.rho, 0n),
  memo: new Uint8Array(64),
  blockNumber: 1n,
  spent: false,
};
const directories: string[] = [];

beforeEach(() => {
  // The test has synthetic state and stubbed RPC reads; any other network access is an error.
  vi.stubGlobal('fetch', () => {
    throw new Error('Unexpected network request');
  });
  vi.spyOn(Date, 'now').mockReturnValue(Number(now) * 1000 + 999);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function savedScan(deadline: bigint | null): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), 'moor-sdk-hold-'));
  directories.push(directory);
  const path = join(directory, 'scan.db');
  const storage = fileStorage(path);
  const store = await IndexedDbStore.open({
    keys,
    pool: chain.pool,
    indexedDB: storage.indexedDB as IDBFactory,
  });
  await store.load();
  await store.apply({
    nextBlock: 2n,
    leaves: fieldBytes([note.commitment]),
    nodes: new Uint8Array(),
    notes: [note],
    spent: [],
    sent: [],
    swaps: [],
    transfers: [],
    withdrawals: [],
    settled: [],
  });
  await store.saveHolds(deadline === null ? new Map() : new Map([[note.nullifier, deadline]]));
  store.close();
  storage.close();
  return path;
}

async function openSavedScan(path: string) {
  const storage = fileStorage(path);
  const moor = createMoor({ chain, rpcUrl: 'https://offline.invalid' });
  moor.client.getBlockNumber = () => Promise.resolve(2n);
  moor.client.getLogs = () => Promise.resolve([]);
  moor.client.readContract = (({ functionName }: { functionName: string }) => {
    const values: Record<string, unknown> = {
      domain: 1n,
      feeAsset: plainNote.assetId,
      deploymentChainId: BigInt(chain.id),
      wrappedNative: chain.uniswap.weth,
      tokens: [],
      isKnownRoot: true,
      nextLeafIndex: 1n,
    };
    if (!(functionName in values)) throw new Error(`Unexpected offline read: ${functionName}`);
    return Promise.resolve(values[functionName]);
  }) as never;
  const balance = await moor.open({ keyRoot: root, storage });
  return {
    balance,
    close: () => {
      balance.close();
      storage.close();
    },
  };
}

it.each([
  { name: 'no hold', deadline: null, available: 1000n },
  { name: 'active hold', deadline: now + 1n, available: 0n },
  { name: 'exact deadline', deadline: now, available: 0n },
  { name: 'expired hold', deadline: now - 1n, available: 1000n },
])(
  '$name: reports spendable notes after sync and storage reopen',
  async ({ deadline, available }) => {
    const path = await savedScan(deadline);
    const first = await openSavedScan(path);
    const opened = first.balance.balanceOf(zeroAddress);
    await first.balance.sync();
    const synced = first.balance.balanceOf(zeroAddress);
    first.close();

    const second = await openSavedScan(path);
    const reopened = second.balance.balanceOf(zeroAddress);
    second.close();

    expect([opened.amount, synced.amount, reopened.amount]).toEqual([1000n, 1000n, 1000n]);
    expect([opened.available, synced.available, reopened.available]).toEqual([
      available,
      available,
      available,
    ]);
  },
);
