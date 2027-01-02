import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createMoor } from '../../src/index';

const url = 'https://node.invalid';
const asked = vi.fn<() => Promise<Response>>();
const json = (body: object, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const served = () => json({ jsonrpc: '2.0', id: 1, result: '0x10' });

/** How Robinhood Chain's public node turns requests down, and how most others do. */
const refusals = {
  'an error in the answer': () =>
    json({ jsonrpc: '2.0', id: 1, error: { code: 429, message: 'Too many requests' } }),
  'the status 429': () => json({}, 429),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', asked);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  asked.mockReset();
});

/** Lets `ms` pass and says how the question stands. */
async function after(ms: number, question: Promise<unknown>) {
  const state = { now: 'open' as unknown };
  question.then(
    (answer) => (state.now = answer),
    () => (state.now = 'refused'),
  );
  await vi.advanceTimersByTimeAsync(ms);
  return state.now;
}

it.each(Object.entries(refusals))(
  'waits for a node that counts requests: %s',
  async (_, refuse) => {
    let free = false;
    setTimeout(() => (free = true), 8_000);
    asked.mockImplementation(() => (free ? served() : refuse()));
    const question = createMoor({ rpcUrl: url }).client.getBlockNumber();
    expect(await after(7_000, question)).toBe('open');
    expect(await after(10_000, question)).toBe(16n);
  },
);

it('does not wait for it without an end', async () => {
  asked.mockImplementation(refusals['the status 429']);
  const question = createMoor({ rpcUrl: url }).client.getBlockNumber();
  expect(await after(120_000, question)).toBe('refused');
});

it('says soon when there is no connection', async () => {
  asked.mockRejectedValue(new TypeError('fetch failed'));
  const question = createMoor({ rpcUrl: url }).client.getBlockNumber();
  expect(await after(3_000, question)).toBe('refused');
});
