import moor from '@moor/config/eslint';

export default [
  { ignores: ['interface/**', 'dist/**', '.cache/**', 'prover/target/**'] },
  ...moor,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            'eslint.config.js',
            'test/package/check.mjs',
            'prover/build.mjs',
            'prover/notices.mjs',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // Shipped code never logs: a stray log could print keys, notes or addresses.
  {
    files: ['src/**/*.ts'],
    rules: { 'no-console': ['error', {}], 'no-debugger': 'error' },
  },
  { files: ['examples/**/*.ts'], rules: { 'no-console': 'off' } },
];
