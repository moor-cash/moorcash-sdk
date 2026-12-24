import { fileURLToPath } from 'node:url';

import { defineConfig } from 'tsdown';

const lazySnarkjs = fileURLToPath(new URL('./src/snarkjs.ts', import.meta.url));

export default defineConfig({
  entry: ['src/index.ts', 'src/node.ts', 'src/browser.ts', 'src/worker.ts'],
  format: 'esm',
  platform: 'neutral',
  target: 'es2023',
  tsconfig: 'tsconfig.build.json',
  dts: true,
  // The web app's private packages go into the bundle; everything on npm stays a dependency.
  deps: { alwaysBundle: [/^@moor\//], neverBundle: [/^node:/] },
  // Drops imports nothing uses any more, such as snarkjs from the published types.
  treeshake: { moduleSideEffects: 'no-external' },
  plugins: [
    {
      name: 'lazy-snarkjs',
      // Ahead of tsdown's own rule, which leaves every dependency as it is.
      resolveId: {
        order: 'pre',
        handler: (id, importer) =>
          id === 'snarkjs' && /shielded.*(?<!\.d)\.ts$/.test(importer ?? '')
            ? lazySnarkjs
            : undefined,
      },
    },
  ],
});
