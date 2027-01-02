import {
  CallExecutionError,
  ExecutionRevertedError,
  HttpRequestError,
  keccak256,
  type PublicClient,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';

import { MoorError } from '../../src/index';
import { approvalsFor, asMoorError, transact, type Payer } from '../../src/submit';

const call = { to: `0x${'ab'.repeat(20)}`, data: '0x', value: 0n } as const;
const dropped = () =>
  new HttpRequestError({ url: 'https://rpc.example', details: 'socket closed' });

const signTransaction = vi.fn((_: { gas: bigint }) => Promise.resolve('0x1234'));
const payer = {
  account: { address: `0x${'cd'.repeat(20)}` },
  prepareTransactionRequest: (request: object) =>
    Promise.resolve({ ...request, gas: 1_000n, maxFeePerGas: 2n }),
  signTransaction,
} as unknown as Payer;

function network(
  send: () => Promise<unknown>,
  receipt: () => Promise<unknown>,
  balance = 1_000_000n,
) {
  const client = {
    getBalance: () => Promise.resolve(balance),
    sendRawTransaction: vi.fn(send),
    waitForTransactionReceipt: vi.fn(receipt),
  };
  return { client: client as unknown as PublicClient, ...client };
}
const quiet = () => undefined;

describe('the approvals of a deposit', () => {
  const [token, owner, spender] = ['11', '22', '33'].map((b) => `0x${b.repeat(20)}` as const) as [
    `0x${string}`,
    `0x${string}`,
    `0x${string}`,
  ];
  const wanted = { token, owner, spender, amount: 100n };
  const reverted = () => new CallExecutionError(new ExecutionRevertedError({}), {});
  const chain = (left: () => Promise<bigint>, approve = () => Promise.resolve({})) =>
    ({ readContract: left, call: approve }) as unknown as PublicClient;
  const holds = (left: bigint) => () => Promise.resolve(left);
  const refuses = () => Promise.reject(reverted());

  it.each([
    { left: 0n, needs: [100n], why: 'the exact amount' },
    { left: 40n, needs: [100n], why: 'the exact amount over an old one' },
  ])('is $why', async ({ left, needs }) => {
    expect(await approvalsFor(chain(holds(left)), wanted)).toEqual(needs);
  });

  it('clears an old approval first where the token asks for that', async () => {
    expect(await approvalsFor(chain(holds(40n), refuses), wanted)).toEqual([0n, 100n]);
  });

  it('is none when such a token already lets the Pool take enough', async () => {
    expect(await approvalsFor(chain(holds(100n), refuses), wanted)).toEqual([]);
  });

  it('is the exact amount for a token that does not say what is left', async () => {
    expect(await approvalsFor(chain(refuses), wanted)).toEqual([100n]);
  });

  it('is not guessed when the network does not answer', async () => {
    const silent = () => Promise.reject(dropped());
    await expect(approvalsFor(chain(silent), wanted)).rejects.toBeInstanceOf(HttpRequestError);
    await expect(approvalsFor(chain(holds(40n), silent), wanted)).rejects.toBeInstanceOf(
      HttpRequestError,
    );
  });
});

describe('transact', () => {
  it.each([
    { balance: 10_000n, gas: 1_500n, why: 'half as much again as the estimate' },
    { balance: 2_900n, gas: 1_200n, why: 'less when the account cannot pay for that' },
    { balance: 1_000n, gas: 1_000n, why: 'the estimate when it cannot pay for more' },
  ])('allows $why', async ({ balance, gas }) => {
    const done = () => Promise.resolve({ status: 'success' });
    const { client } = network(done, done, balance);
    await transact(client, payer, { ...call, value: 500n }, quiet);
    expect(signTransaction.mock.lastCall![0].gas).toBe(gas);
  });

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
