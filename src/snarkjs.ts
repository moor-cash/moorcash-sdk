/**
 * What the web app's packages get for `import 'snarkjs'` (tsdown.config.ts): the same functions, loaded with the first proof.
 * Half a megabyte of code then stays out of programs and pages that only read a balance.
 */
import type * as Snarkjs from 'snarkjs';

const load = () => import('snarkjs');

export const groth16: Pick<typeof Snarkjs.groth16, 'fullProve' | 'prove'> = {
  fullProve: async (...args) => (await load()).groth16.fullProve(...args),
  prove: async (...args) => (await load()).groth16.prove(...args),
};

export const wtns: typeof Snarkjs.wtns = {
  calculate: async (...args) => (await load()).wtns.calculate(...args),
};

export const curves: typeof Snarkjs.curves = {
  getCurveFromName: async (...args) => (await load()).curves.getCurveFromName(...args),
};
