import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

import { robinhood } from '@moorcash/sdk';
import { createTestClient, http } from 'viem';
import type { TestProject } from 'vitest/node';

import { realProver } from './prover';

declare module 'vitest' {
  interface ProvidedContext {
    rpcUrl: string;
  }
}

/**
 * Starts anvil with a private copy of Robinhood Chain and the real Pool on it. It only reads the public chain: transactions
 * stay on this computer. All test files share one copy, because the public RPC limits how much can be read.
 */
export default async function setup({ provide }: TestProject): Promise<() => void> {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const test = createTestClient({ mode: 'anvil', transport: http(url) });
  const anvil = spawn(
    'anvil',
    [
      '--fork-url',
      robinhood.rpcUrl,
      '--hardfork',
      'prague',
      '--port',
      String(port),
      '--prune-history',
      '500',
      '--silent',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let complaint = '';
  anvil.stderr.on('data', (text: Buffer) => (complaint += text.toString()));
  anvil.once('error', (e) => (complaint += `${e.message}; is Foundry on the PATH?`));
  // The real chain makes about nine blocks a second; anvil waits for transactions, and the scan for blocks.
  const heartbeat = setInterval(
    () => void test.mine({ blocks: 5, interval: 0 }).catch(() => undefined),
    500,
  );
  const stop = () => {
    clearInterval(heartbeat);
    if (anvil.exitCode === null) anvil.kill();
  };
  process.once('exit', stop);

  for (let attempt = 0; attempt < 600; attempt++) {
    if (complaint || anvil.exitCode !== null) break;
    if (await test.request({ method: 'eth_chainId' as never }).catch(() => null)) {
      provide('rpcUrl', url);
      // Downloads the circuit files before the first run, once for all test files.
      await realProver();
      return stop;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  stop();
  throw new Error(`anvil did not start: ${complaint}`);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}
