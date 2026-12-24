import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts', 'src/node.ts', 'src/node-worker.ts', 'src/browser.ts', 'src/worker.ts'],
  format: 'esm',
  platform: 'neutral',
  target: 'es2023',
  tsconfig: 'tsconfig.build.json',
  dts: true,
  // The web app's private packages go into the bundle; everything on npm stays a dependency.
  deps: { alwaysBundle: [/^@moor\//], neverBundle: [/^node:/, 'snarkjs'] },
  // Drops imports that nothing uses: the web app proves with snarkjs, and this package does not.
  treeshake: { moduleSideEffects: 'no-external' },
});
