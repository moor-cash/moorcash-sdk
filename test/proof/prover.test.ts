import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import type { Prover } from '@moorcash/sdk';
import { nodeProver } from '@moorcash/sdk/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { groth16Prover } from '../../src/prover/groth16';
import { CIRCUIT_DIRECTORY, realProver } from '../fork/prover';
import { verifier } from './verify';

type Input = Parameters<Prover['prove']>[0];
type Json = string | Json[];

const read = <T>(name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, name), 'utf8')) as T;
const numbers = (value: Json): unknown =>
  Array.isArray(value) ? value.map(numbers) : BigInt(value);

/** Made-up payments of every kind, with the public signals the web app's circuit tests expect of them. */
const inputs = Object.fromEntries(
  Object.entries(read<Record<string, Record<string, Json>>>('inputs.json')).map(([name, input]) => [
    name,
    Object.fromEntries(Object.entries(input).map(([k, v]) => [k, numbers(v)])) as Input,
  ]),
);
const expected = read<Record<string, string[]>>('public-signals.json');

let prover: Prover;
let verify: ReturnType<typeof verifier>;
beforeAll(async () => {
  prover = await realProver();
  verify = verifier(readFileSync(join(CIRCUIT_DIRECTORY, 'joinsplit.zkey')));
});
afterAll(() => prover?.close());

describe('proves', () => {
  it.each(Object.keys(inputs))('%s', async (name) => {
    const { proof, publicSignals } = await prover.prove(inputs[name]!);
    expect(publicSignals.map(String)).toEqual(expected[name]);
    expect(verify(proof, publicSignals)).toBe(true);
    const changed = publicSignals.with(0, publicSignals[0]! + 1n);
    expect(verify(proof, changed)).toBe(false);
  });
});

it('blinds every proof afresh, on any number of threads', async () => {
  const [input] = Object.values(inputs) as [Input];
  const three = await nodeProver({ directory: CIRCUIT_DIRECTORY, threads: 3 });
  // Two at once on the same threads, as two balances with one prover would ask.
  const proofs = await Promise.all([three.prove(input), three.prove(input), prover.prove(input)]);
  await three.close();
  for (const { proof, publicSignals } of proofs) expect(verify(proof, publicSignals)).toBe(true);
  expect(new Set(proofs.map(({ proof }) => proof.pi_a[0])).size).toBe(3);
});

it('refuses input that does not satisfy the circuit, and goes on proving', async () => {
  const input = inputs.relayedSwapWithChange!;
  await expect(prover.prove({ ...input, root: 12345n })).rejects.toThrow('does not satisfy');
  await expect(prover.prove({ ...input, root: -1n })).rejects.toThrow('out of range');
  await expect(prover.prove({ ...input, root: [1n, 2n] })).rejects.toThrow('values for root');
  const { root: _root, ...missing } = input;
  await expect(prover.prove(missing)).rejects.toThrow('not every signal');
  const { proof, publicSignals } = await prover.prove(input);
  expect(verify(proof, publicSignals)).toBe(true);
});

it('drops a proof it was closed on, and starts again for the next', async () => {
  const [input] = Object.values(inputs) as [Input];
  const other = await nodeProver({ directory: CIRCUIT_DIRECTORY, threads: 2 });
  const dropped = expect(other.prove(input)).rejects.toThrow('closed');
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await other.close();
  await dropped;
  const { proof, publicSignals } = await other.prove(input);
  expect(verify(proof, publicSignals)).toBe(true);
  await other.close();
});

it('fails a proof whose thread crashes, and makes the next one with new threads', async () => {
  const [input] = Object.values(inputs) as [Input];
  const threads: Worker[] = [];
  let crashes = 1;
  const other = groth16Prover({
    workers: 4,
    load: () =>
      Promise.resolve({
        circuit: readFileSync(join(CIRCUIT_DIRECTORY, 'joinsplit.wasm')),
        provingKey: readFileSync(join(CIRCUIT_DIRECTORY, 'joinsplit.zkey')),
      }),
    startWorker: () => {
      const thread = new Worker(new URL('../../dist/node-worker.js', import.meta.url));
      threads.push(thread);
      return {
        post(request, transfer) {
          thread.postMessage(request, transfer);
          if (request.task === 'sum' && crashes-- > 0) void thread.terminate();
        },
        listen(onReply, onFailure) {
          thread.on('message', onReply);
          thread.on('exit', () => onFailure(new Error('the thread is gone')));
        },
        terminate: () => thread.terminate(),
      };
    },
  });
  await expect(other.prove(input)).rejects.toThrow('the thread is gone');
  const { proof, publicSignals } = await other.prove(input);
  expect(verify(proof, publicSignals)).toBe(true);
  expect(threads).toHaveLength(8);
  await other.close();
});
