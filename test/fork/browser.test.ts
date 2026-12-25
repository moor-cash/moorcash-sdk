import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { NATIVE_COIN, depositFee, robinhood, withdrawalFee } from '@moorcash/sdk';
import * as playwright from 'playwright';
import { erc20Abi, parseEther, parseUnits } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { build, preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { fund, held, moor, rpcUrl } from './chain-copy';
import { CIRCUIT_DIRECTORY } from './prover';

const PART_SIZE = 20_971_520;
const USDG = robinhood.tokens[0]!.address;
const usdg = (amount: string) => parseUnits(amount, 6);
/** What the README asks of a page, and nothing more. */
const CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src *";
/** For a computer where one of them does not start: BROWSERS=chromium,webkit */
const ENGINES = (process.env.BROWSERS ?? 'chromium,firefox,webkit').split(',') as (
  'chromium' | 'firefox' | 'webkit'
)[];
const page = join(import.meta.dirname, 'page');
const dist = (name: string) => join(import.meta.dirname, `../../dist/${name}.js`);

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
    preview: { port: 0, host: '127.0.0.1', headers: { 'Content-Security-Policy': CSP } },
    plugins: [
      {
        name: 'circuit-files',
        configurePreviewServer: ({ middlewares }) => {
          middlewares.use('/proving', (request, response) => {
            const [, name, part] = /-(joinsplit\.\w+)\.gz\.(\d+)$/.exec(request.url ?? '')!;
            const at = Number(part) * PART_SIZE;
            const file = readFileSync(join(CIRCUIT_DIRECTORY, name!));
            response.end(gzipSync(file.subarray(at, at + PART_SIZE), { level: 1 }));
          });
        },
      },
    ],
  });
}

beforeAll(async () => {
  site = await serve();
});
afterAll(async () => {
  await site?.close();
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

it.each(ENGINES)('makes every kind of payment in %s', async (engine) => {
  const privateKey = generatePrivateKey();
  const account = await fund('2', [{ token: USDG, amount: usdg('500') }], privateKey);
  const friend = await moor.open({ account: await fund('0') });
  const shop = privateKeyToAccount(generatePrivateKey()).address;

  const browser = await playwright[engine].launch();
  try {
    const tab = await browser.newPage();
    await tab.goto(site.resolvedUrls!.local[0]!);
    const result = await tab.evaluate(([url, key, to, payee]) => window.pay(url, key, to, payee), [
      rpcUrl,
      privateKey,
      friend.address,
      shop,
    ] as const);

    const coin = parseEther('1');
    expect(result.kinds.toSorted()).toEqual(['deposit', 'deposit', 'sent', 'swap', 'withdrawal']);
    expect(result.dollars).toBe(usdg('200') - depositFee(usdg('500')));
    expect(result.coins).toBeGreaterThanOrEqual(
      coin - depositFee(coin) - parseEther('0.2') + result.bought,
    );
    expect(result.databases).toBeGreaterThan(0);

    const here = await moor.open({ account });
    expect(here.address).toBe(result.address);
    expect(held(here)).toEqual({ [NATIVE_COIN]: result.coins, [USDG]: result.dollars });
  } finally {
    await browser.close();
  }

  await friend.sync();
  expect(friend.history()).toMatchObject([
    { kind: 'received', amount: parseEther('0.2'), memo: 'Invoice 42' },
  ]);
  const received = await moor.client.readContract({
    address: USDG,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [shop],
  });
  expect(received).toBe(usdg('100') - withdrawalFee(usdg('100')));
});
