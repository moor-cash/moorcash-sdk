import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Tests that prove run the built package, because that is what people install. Their scripts build it first. */
const built = {
  '@moorcash/sdk/node': here('./dist/node.js'),
  '@moorcash/sdk': here('./dist/index.js'),
};

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/unit/*.test.ts'] } },
      {
        // The web app's own tests of what it saves, on this package's SQLite.
        root: here('./interface/packages/shielded'),
        test: { name: 'store', include: ['test/store-idb.test.ts'], testTimeout: 60_000 },
        resolve: { alias: { 'fake-indexeddb': here('./test/sqlite-factory.ts') } },
        server: { fs: { strict: false } },
      },
      {
        test: { name: 'proof', include: ['test/proof/*.test.ts'], testTimeout: 120_000 },
        resolve: { alias: built },
      },
      {
        test: {
          name: 'fork',
          include: ['test/fork/*.test.ts'],
          globalSetup: ['test/fork/setup.ts'],
          testTimeout: 300_000,
          hookTimeout: 120_000,
        },
        resolve: { alias: built },
      },
    ],
  },
});
