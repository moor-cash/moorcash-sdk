import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NATIVE_COIN, depositFee } from '@moorcash/sdk';
import { chromium, type Browser } from 'playwright';
import { parseEther } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { build, preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { fund, moor, rpcUrl } from './chain-copy';
import { CIRCUIT_DIRECTORY } from './prover';

const PART_SIZE = 20_971_520;
const page = join(import.meta.dirname, 'page');
const dist = (name: string) => join(import.meta.dirname, `../../dist/${name}.js`);

let browser: Browser;
let site: PreviewServer;
let outDir: string;

/** Builds the page as a developer's own bundler would, and serves it with the circuit in moor.cash's parts. */
async function serve(): Promise<PreviewServer> {
  outDir = mkdtempSync(join(tmpdir(), 'moor-sdk-page-'));
  const config = { root: page, configFile: false, logLevel: 'warn' } as const;
  await build({
    ...config,
    resolve: {
      alias: [
        { find: /^@moorcash\/sdk$/, replacement: dist('index') },
        { find: /^@moorcash\/sdk\/(\w+)$/, replacement: dist('$1') },
      ],
    },
    worker: { format: 'es' },
    build: { outDir, emptyOutDir: true },
  });
  return preview({
    ...config,
    build: { outDir },
    preview: { port: 0, host: '127.0.0.1' },
    plugins: [
      {
        name: 'circuit-files',
        configurePreviewServer: ({ middlewares }) => {
          middlewares.use('/proving', (request, response) => {
            const [, name, part] = /-(joinsplit\.\w+)\.(\d+)$/.exec(request.url ?? '')!;
            const at = Number(part) * PART_SIZE;
            response.end(readFileSync(join(CIRCUIT_DIRECTORY, name!)).subarray(at, at + PART_SIZE));
          });
        },
      },
    ],
  });
}

beforeAll(async () => {
  [site, browser] = await Promise.all([serve(), chromium.launch()]);
});
afterAll(async () => {
  await browser?.close();
  await site?.close();
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

it('deposits from a web page, and finds the balance again in its IndexedDB', async () => {
  const privateKey = generatePrivateKey();
  const account = await fund('2', [], privateKey);

  const tab = await browser.newPage();
  await tab.goto(site.resolvedUrls!.local[0]!);
  const result = await tab.evaluate(([url, key]) => window.deposit(url, key), [
    rpcUrl,
    privateKey,
  ] as const);

  const amount = parseEther('1');
  expect(result.amount).toBe(String(amount - depositFee(amount)));
  const here = await moor.open({ account });
  expect(here.address).toBe(result.address);
  expect(here.balanceOf(NATIVE_COIN).amount).toBe(BigInt(result.amount));
});
