import { HttpRequestError, keccak256, type PublicClient } from 'viem';
import { describe, expect, it, vi } from 'vitest';

import { MoorError } from '../../src/index';
import { asMoorError, transact, type Payer } from '../../src/submit';

const call = { to: `0x${'ab'.repeat(20)}`, data: '0x', value: 0n } as const;
const dropped = () =>
  new HttpRequestError({ url: 'https://rpc.example', details: 'socket closed' });

const payer = {
  prepareTransactionRequest: (request: unknown) => Promise.resolve(request),
  signTransaction: () => Promise.resolve('0x1234'),
} as unknown as Payer;

function network(send: () => Promise<unknown>, receipt: () => Promise<unknown>) {
  const client = { sendRawTransaction: vi.fn(send), waitForTransactionReceipt: vi.fn(receipt) };
  return { client: client as unknown as PublicClient, ...client };
}
const quiet = () => undefined;

describe('transact', () => {
  it('finds a payment that got through although the answer was lost', async () => {
    const { client, sendRawTransaction } = network(
      () => Promise.reject(dropped()),
      () => Promise.resolve({ status: 'success' }),
    );
    await expect(transact(client, payer, call, quiet)).resolves.toMatch(/^0x[0-9a-f]{64}$/);
    expect(sendRawTransaction).toHaveBeenCalledOnce();
  });

  it('says so, with the hash, when it cannot tell whether a payment got through', async () => {
    const { client } = network(
      () => Promise.reject(dropped()),
      () => Promise.reject(dropped()),
    );
    const failure = await transact(client, payer, call, quiet).catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'unconfirmed', hash: keccak256('0x1234') });
  });

  it('reports a transaction that was mined and failed', async () => {
    const { client } = network(
      () => Promise.resolve('0x'),
      () => Promise.resolve({ status: 'reverted' }),
    );
    await expect(transact(client, payer, call, quiet)).rejects.toMatchObject({ code: 'refused' });
  });
});

describe('asMoorError', () => {
  it('keeps the RPC URL, which often holds an API key, out of its own message', () => {
    const error = asMoorError(dropped(), () => false);
    expect(error).toBeInstanceOf(MoorError);
    expect(error.code).toBe('offline');
    expect(error.message).not.toContain('rpc.example');
  });
});
